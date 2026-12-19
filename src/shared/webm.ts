// Rewrites a browser-recorded WebM/Opus take into a file every player can
// stream and seek. No audio is decoded or re-encoded: the Opus packets are
// copied byte for byte, only the container around them changes.
//
// Chrome's MediaRecorder (and Firefox's) writes WebM as a live stream:
//
// - the Segment and every Cluster have unknown size,
// - there is no Duration, no SeekHead and no Cues,
// - each block is stamped with the capture clock, not the audio it holds.
//   A recording of 60 ms Opus packets arrives stamped 0, 46, 119, 159, 240…:
//   gaps alternate 40 ms and 80 ms while every packet plays 60 ms.
//
// Chrome and Firefox decode the packets back to back and hide this. Safari
// (iOS 17.4+, macOS) honours each block's timestamp: overlapping packets get
// cut and gaps play as silence, a dozen times a second, so the take crackles
// and drops out; with no Duration or Cues it also cannot learn the length or
// seek, and its clock jumps around while it hunts for data.
//
// The rewrite re-times every packet from the duration its Opus TOC byte
// declares (RFC 6716 §3.1), so the timeline is gapless and exact, writes known
// sizes, a Duration, a SeekHead, and Cues up front pointing at ~5 second
// Clusters.

// IDS

const ID = {
  Ebml: 0x1a45dfa3,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Seek: 0x4dbb,
  SeekId: 0x53ab,
  SeekPosition: 0x53ac,
  Info: 0x1549a966,
  TimecodeScale: 0x2ad7b1,
  Duration: 0x4489,
  MuxingApp: 0x4d80,
  WritingApp: 0x5741,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  CodecId: 0x86,
  Cluster: 0x1f43b675,
  Timecode: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  DiscardPadding: 0x75a2,
  Cues: 0x1c53bb6b,
  CuePoint: 0xbb,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  CueClusterPosition: 0xf1,
} as const

// Elements that may follow a Cluster at Segment level. One of these ends an
// unknown-size Cluster.
const SEGMENT_CHILDREN: ReadonlySet<number> = new Set([
  ID.SeekHead,
  ID.Info,
  ID.Tracks,
  ID.Cluster,
  ID.Cues,
  0x1941a469, // Attachments
  0x1043a770, // Chapters
  0x1254c367, // Tags
])

const TRACK_TYPE_AUDIO = 2
const OPUS_CODEC_ID = 'A_OPUS'
const NANOSECONDS_PER_MILLISECOND = 1_000_000
// Opus timestamps always count 48 kHz samples, whatever the input rate.
const OPUS_SAMPLES_PER_MILLISECOND = 48
const MAX_OPUS_PACKET_SAMPLES = 120 * OPUS_SAMPLES_PER_MILLISECOND
const CLUSTER_SPAN_MS = 5_000
const KEYFRAME_FLAG = 0x80
const LACING_FLAGS = 0x06
const MUXING_APP = 'Audetic Takes'

export interface NormalizedWebm {
  readonly bytes: Uint8Array<ArrayBuffer>
  readonly durationMs: number
}

// READING

interface ElementHeader {
  readonly id: number
  readonly dataStart: number
  // `undefined` for unknown size (all size bits set).
  readonly size: number | undefined
}

class Malformed extends Error {}

const vintLength = (firstByte: number): number => {
  for (let length = 1; length <= 8; length++) {
    if (firstByte & (0x80 >> (length - 1))) {
      return length
    }
  }
  throw new Malformed('Bad EBML variable-length integer.')
}

const readId = (bytes: Uint8Array, offset: number) => {
  const length = vintLength(bytes[offset] ?? 0)
  if (length > 4 || offset + length > bytes.length) {
    throw new Malformed('Bad element id.')
  }
  let id = 0
  for (let index = 0; index < length; index++) {
    id = id * 256 + bytes[offset + index]!
  }
  return { id, length }
}

const readVint = (bytes: Uint8Array, offset: number) => {
  if (offset >= bytes.length) {
    throw new Malformed('Truncated integer.')
  }
  const first = bytes[offset]!
  const length = vintLength(first)
  if (offset + length > bytes.length) {
    throw new Malformed('Truncated integer.')
  }
  const firstBits = first & (0xff >> length)
  let value = firstBits
  let isAllOnes = firstBits === 0xff >> length
  for (let index = 1; index < length; index++) {
    const byte = bytes[offset + index]!
    value = value * 256 + byte
    isAllOnes = isAllOnes && byte === 0xff
  }
  return { value: isAllOnes ? undefined : value, length }
}

const readHeader = (bytes: Uint8Array, offset: number): ElementHeader => {
  const id = readId(bytes, offset)
  const size = readVint(bytes, offset + id.length)
  return {
    id: id.id,
    dataStart: offset + id.length + size.length,
    size: size.value,
  }
}

// A header that cannot be read where data simply ran out marks the end of a
// recording cut short.
const readHeaderOrEnd = (
  bytes: Uint8Array,
  offset: number,
): ElementHeader | undefined => {
  try {
    return readHeader(bytes, offset)
  } catch (error) {
    if (error instanceof Malformed) {
      return undefined
    }
    throw error
  }
}

const readUint = (bytes: Uint8Array, start: number, size: number): number => {
  let value = 0
  for (let index = 0; index < size; index++) {
    value = value * 256 + bytes[start + index]!
  }
  return value
}

const readAscii = (bytes: Uint8Array, start: number, size: number): string =>
  String.fromCharCode(...bytes.subarray(start, start + size)).replace(
    /\0+$/,
    '',
  )

// Calls `visit` for each child element in [start, end). Stops early, without
// error, at an element that runs past the end of the data: recordings cut
// short end mid-block.
const forEachChild = (
  bytes: Uint8Array,
  start: number,
  end: number,
  visit: (header: ElementHeader, end: number) => void,
) => {
  let offset = start
  while (offset < end) {
    const header = readHeader(bytes, offset)
    if (header.size === undefined) {
      throw new Malformed('Unknown size inside a sized element.')
    }
    const childEnd = header.dataStart + header.size
    if (childEnd > end) {
      return
    }
    visit(header, childEnd)
    offset = childEnd
  }
}

// OPUS

// RFC 6716 §3.1: the TOC byte's configuration picks the frame size, its last
// two bits how many frames the packet holds.
export const opusPacketSamples = (packet: Uint8Array): number | undefined => {
  const toc = packet[0]
  if (toc === undefined) {
    return undefined
  }
  const config = toc >> 3
  const frameSamples =
    config < 12
      ? [480, 960, 1920, 2880][config % 4]!
      : config < 16
        ? [480, 960][config % 2]!
        : [120, 240, 480, 960][config % 4]!
  const code = toc & 0x03
  const frameCount =
    code === 0
      ? 1
      : code === 3
        ? packet.length < 2
          ? 0
          : packet[1]! & 0x3f
        : 2
  const samples = frameSamples * frameCount
  return samples > 0 && samples <= MAX_OPUS_PACKET_SAMPLES ? samples : undefined
}

// PARSING

interface Frame {
  readonly payload: Uint8Array
  readonly isKeyframe: boolean
  readonly maybeDiscardPadding: Uint8Array | undefined
}

interface ParsedWebm {
  readonly ebmlHeader: Uint8Array
  readonly tracks: Uint8Array
  readonly trackNumber: number
  readonly maybeWritingApp: string | undefined
  readonly frames: ReadonlyArray<Frame>
}

const opusTrackNumber = (bytes: Uint8Array, header: ElementHeader) => {
  const entries: Array<{ number: number; type: number; codec: string }> = []
  const tracksEnd = header.dataStart + header.size!
  forEachChild(bytes, header.dataStart, tracksEnd, (entry, entryEnd) => {
    if (entry.id !== ID.TrackEntry) {
      return
    }
    let number = 0
    let type = 0
    let codec = ''
    forEachChild(bytes, entry.dataStart, entryEnd, field => {
      if (field.id === ID.TrackNumber) {
        number = readUint(bytes, field.dataStart, field.size!)
      } else if (field.id === ID.TrackType) {
        type = readUint(bytes, field.dataStart, field.size!)
      } else if (field.id === ID.CodecId) {
        codec = readAscii(bytes, field.dataStart, field.size!)
      }
    })
    entries.push({ number, type, codec })
  })
  const [only] = entries
  return entries.length === 1 &&
    only !== undefined &&
    only.number > 0 &&
    only.type === TRACK_TYPE_AUDIO &&
    only.codec === OPUS_CODEC_ID
    ? only.number
    : undefined
}

// A Block or SimpleBlock body: track number, 16-bit relative time, flags,
// then the frame. Laced blocks (several frames in one) are not handled.
const readBlock = (
  bytes: Uint8Array,
  start: number,
  end: number,
  trackNumber: number,
) => {
  const track = readVint(bytes, start)
  const flagsAt = start + track.length + 2
  if (track.value !== trackNumber || flagsAt >= end) {
    throw new Malformed('Block for an unexpected track.')
  }
  const flags = bytes[flagsAt]!
  if (flags & LACING_FLAGS) {
    throw new Malformed('Laced blocks are not supported.')
  }
  return { flags, payload: bytes.subarray(flagsAt + 1, end) }
}

const parse = (bytes: Uint8Array): ParsedWebm => {
  const ebml = readHeader(bytes, 0)
  if (ebml.id !== ID.Ebml || ebml.size === undefined) {
    throw new Malformed('Not an EBML file.')
  }
  const ebmlEnd = ebml.dataStart + ebml.size
  const segment = readHeader(bytes, ebmlEnd)
  if (segment.id !== ID.Segment) {
    throw new Malformed('No Segment.')
  }
  const segmentEnd =
    segment.size === undefined
      ? bytes.length
      : Math.min(bytes.length, segment.dataStart + segment.size)

  let tracks: Uint8Array | undefined
  let trackNumber: number | undefined
  let maybeWritingApp: string | undefined
  const frames: Array<Frame> = []

  const readCluster = (start: number, end: number): number => {
    let offset = start
    while (offset < end) {
      const header = readHeaderOrEnd(bytes, offset)
      if (header === undefined) {
        return end
      }
      if (SEGMENT_CHILDREN.has(header.id)) {
        return offset
      }
      if (header.size === undefined) {
        throw new Malformed('Unknown size inside a Cluster.')
      }
      const childEnd = header.dataStart + header.size
      if (childEnd > end) {
        return end
      }
      if (header.id === ID.SimpleBlock || header.id === ID.BlockGroup) {
        if (trackNumber === undefined) {
          throw new Malformed('Blocks before Tracks.')
        }
        const number = trackNumber
        if (header.id === ID.SimpleBlock) {
          const block = readBlock(bytes, header.dataStart, childEnd, number)
          frames.push({
            payload: block.payload,
            isKeyframe: (block.flags & KEYFRAME_FLAG) !== 0,
            maybeDiscardPadding: undefined,
          })
        } else {
          let payload: Uint8Array | undefined
          let maybeDiscardPadding: Uint8Array | undefined
          forEachChild(bytes, header.dataStart, childEnd, (child, end) => {
            if (child.id === ID.Block) {
              payload = readBlock(bytes, child.dataStart, end, number).payload
            } else if (child.id === ID.DiscardPadding) {
              maybeDiscardPadding = bytes.subarray(child.dataStart, end)
            }
          })
          if (payload !== undefined) {
            frames.push({ payload, isKeyframe: true, maybeDiscardPadding })
          }
        }
      }
      offset = childEnd
    }
    return end
  }

  let offset = segment.dataStart
  while (offset < segmentEnd) {
    const header = readHeaderOrEnd(bytes, offset)
    if (header === undefined) {
      break
    }
    if (header.id === ID.Cluster) {
      const clusterEnd =
        header.size === undefined
          ? segmentEnd
          : Math.min(segmentEnd, header.dataStart + header.size)
      const stoppedAt = readCluster(header.dataStart, clusterEnd)
      offset = header.size === undefined ? stoppedAt : clusterEnd
      continue
    }
    if (header.size === undefined) {
      throw new Malformed('Unknown size outside a Cluster.')
    }
    const end = header.dataStart + header.size
    if (end > segmentEnd) {
      break
    }
    if (header.id === ID.Tracks) {
      if (tracks !== undefined) {
        throw new Malformed('Two Tracks elements.')
      }
      tracks = bytes.subarray(offset, end)
      trackNumber = opusTrackNumber(bytes, header)
      if (trackNumber === undefined) {
        throw new Malformed('Not a single Opus audio track.')
      }
    } else if (header.id === ID.Info) {
      forEachChild(bytes, header.dataStart, end, field => {
        if (field.id === ID.WritingApp) {
          maybeWritingApp = readAscii(bytes, field.dataStart, field.size!)
        }
      })
    }
    offset = end
  }

  if (tracks === undefined || trackNumber === undefined) {
    throw new Malformed('No Tracks.')
  }
  return {
    ebmlHeader: bytes.subarray(0, ebmlEnd),
    tracks,
    trackNumber,
    maybeWritingApp,
    frames,
  }
}

// WRITING
//
// The output is measured first and then written once into a buffer of exactly
// that size: Workers on the free plan get 10 ms of CPU per request, so this
// avoids building and copying thousands of small arrays.

const idLength = (id: number): number =>
  id > 0xffffff ? 4 : id > 0xffff ? 3 : id > 0xff ? 2 : 1

// All-ones is reserved for "unknown size", hence the - 1.
const sizeLength = (size: number): number => {
  let length = 1
  while (size >= 2 ** (7 * length) - 1) {
    length++
  }
  return length
}

const uintLength = (value: number): number => {
  let length = 1
  while (value >= 2 ** (8 * length)) {
    length++
  }
  return length
}

const elementLength = (id: number, bodyLength: number, sizeWidth?: number) =>
  idLength(id) + (sizeWidth ?? sizeLength(bodyLength)) + bodyLength

const uintElementLength = (id: number, value: number, width?: number) =>
  elementLength(id, width ?? uintLength(value))

// A uint that is a byte position gets a fixed 8 bytes, so the sizes of the
// elements holding positions never depend on the positions themselves.
const POSITION_WIDTH = 8
const SEGMENT_SIZE_WIDTH = 8

const makeWriter = (length: number) => {
  const bytes = new Uint8Array(length)
  const view = new DataView(bytes.buffer)
  let at = 0
  const bigEndian = (value: number, width: number) => {
    let rest = value
    for (let index = width - 1; index >= 0; index--) {
      bytes[at + index] = rest % 256
      rest = Math.floor(rest / 256)
    }
    at += width
  }
  const writer = {
    bytes,
    at: () => at,
    id: (id: number) => bigEndian(id, idLength(id)),
    size: (size: number, width?: number) => {
      const sizeWidth = width ?? sizeLength(size)
      const start = at
      bigEndian(size, sizeWidth)
      bytes[start]! |= 0x80 >> (sizeWidth - 1)
    },
    header: (id: number, bodyLength: number, sizeWidth?: number) => {
      writer.id(id)
      writer.size(bodyLength, sizeWidth)
    },
    uint: (id: number, value: number, width?: number) => {
      const valueWidth = width ?? uintLength(value)
      writer.header(id, valueWidth)
      bigEndian(value, valueWidth)
    },
    float64: (id: number, value: number) => {
      writer.header(id, 8)
      view.setFloat64(at, value)
      at += 8
    },
    raw: (chunk: Uint8Array) => {
      bytes.set(chunk, at)
      at += chunk.length
    },
    blockHeader: (trackNumber: number, relativeMs: number, flags: number) => {
      writer.size(trackNumber)
      view.setInt16(at, relativeMs)
      at += 2
      bytes[at++] = flags
    },
  }
  return writer
}

type Writer = ReturnType<typeof makeWriter>

interface Cluster {
  readonly timeMs: number
  readonly firstFrame: number
  readonly endFrame: number
  readonly bodyLength: number
}

const write = (parsed: ParsedWebm): NormalizedWebm => {
  const { frames, trackNumber } = parsed
  const blockHeaderLength = sizeLength(trackNumber) + 3

  // Timeline: each packet starts where the previous one's audio ended.
  const frameTimesMs = new Float64Array(frames.length)
  const frameLengths = new Float64Array(frames.length)
  let samples = 0
  frames.forEach((frame, index) => {
    const frameSamples = opusPacketSamples(frame.payload)
    if (frameSamples === undefined) {
      throw new Malformed('A packet that is not Opus.')
    }
    frameTimesMs[index] = Math.round(samples / OPUS_SAMPLES_PER_MILLISECOND)
    samples += frameSamples
    const blockLength = blockHeaderLength + frame.payload.length
    frameLengths[index] =
      frame.maybeDiscardPadding === undefined
        ? elementLength(ID.SimpleBlock, blockLength)
        : elementLength(
            ID.BlockGroup,
            elementLength(ID.Block, blockLength) +
              elementLength(
                ID.DiscardPadding,
                frame.maybeDiscardPadding.length,
              ),
          )
  })
  if (frames.length === 0) {
    throw new Malformed('No audio.')
  }
  const durationMs = samples / OPUS_SAMPLES_PER_MILLISECOND

  const clusters: Array<Cluster> = []
  let firstFrame = 0
  while (firstFrame < frames.length) {
    const timeMs = frameTimesMs[firstFrame]!
    let endFrame = firstFrame
    let bodyLength = uintElementLength(ID.Timecode, timeMs)
    while (
      endFrame < frames.length &&
      frameTimesMs[endFrame]! - timeMs < CLUSTER_SPAN_MS
    ) {
      bodyLength += frameLengths[endFrame]!
      endFrame++
    }
    clusters.push({ timeMs, firstFrame, endFrame, bodyLength })
    firstFrame = endFrame
  }

  const writingApp = encodeAscii(parsed.maybeWritingApp ?? MUXING_APP)
  const muxingApp = encodeAscii(MUXING_APP)
  const infoBodyLength =
    uintElementLength(ID.TimecodeScale, NANOSECONDS_PER_MILLISECOND) +
    elementLength(ID.Duration, 8) +
    elementLength(ID.MuxingApp, muxingApp.length) +
    elementLength(ID.WritingApp, writingApp.length)
  const seekBodyLength = (id: number) =>
    elementLength(ID.SeekId, idLength(id)) +
    uintElementLength(ID.SeekPosition, 0, POSITION_WIDTH)
  const SEEK_TARGETS = [ID.Info, ID.Tracks, ID.Cues]
  const seekHeadBodyLength = SEEK_TARGETS.reduce(
    (total, id) => total + elementLength(ID.Seek, seekBodyLength(id)),
    0,
  )
  const cueTrackPositionsBodyLength =
    uintElementLength(ID.CueTrack, trackNumber) +
    uintElementLength(ID.CueClusterPosition, 0, POSITION_WIDTH)
  const cueTrackPositionsLength = elementLength(
    ID.CueTrackPositions,
    cueTrackPositionsBodyLength,
  )
  const cuePointBodyLength = (cluster: Cluster) =>
    uintElementLength(ID.CueTime, cluster.timeMs) + cueTrackPositionsLength
  const cuesBodyLength = clusters.reduce(
    (total, cluster) =>
      total + elementLength(ID.CuePoint, cuePointBodyLength(cluster)),
    0,
  )

  // Positions count from the start of the Segment's data.
  const infoAt = elementLength(ID.SeekHead, seekHeadBodyLength)
  const tracksAt = infoAt + elementLength(ID.Info, infoBodyLength)
  const cuesAt = tracksAt + parsed.tracks.length
  const clustersAt = cuesAt + elementLength(ID.Cues, cuesBodyLength)
  const segmentBodyLength = clusters.reduce(
    (total, cluster) => total + elementLength(ID.Cluster, cluster.bodyLength),
    clustersAt,
  )

  const out = makeWriter(
    parsed.ebmlHeader.length +
      elementLength(ID.Segment, segmentBodyLength, SEGMENT_SIZE_WIDTH),
  )
  out.raw(parsed.ebmlHeader)
  out.header(ID.Segment, segmentBodyLength, SEGMENT_SIZE_WIDTH)
  const segmentDataAt = out.at()

  out.header(ID.SeekHead, seekHeadBodyLength)
  const positions = [infoAt, tracksAt, cuesAt]
  SEEK_TARGETS.forEach((id, index) => {
    out.header(ID.Seek, seekBodyLength(id))
    out.header(ID.SeekId, idLength(id))
    out.id(id)
    out.uint(ID.SeekPosition, positions[index]!, POSITION_WIDTH)
  })

  out.header(ID.Info, infoBodyLength)
  out.uint(ID.TimecodeScale, NANOSECONDS_PER_MILLISECOND)
  out.float64(ID.Duration, durationMs)
  out.header(ID.MuxingApp, muxingApp.length)
  out.raw(muxingApp)
  out.header(ID.WritingApp, writingApp.length)
  out.raw(writingApp)

  out.raw(parsed.tracks)

  out.header(ID.Cues, cuesBodyLength)
  let clusterAt = clustersAt
  for (const cluster of clusters) {
    out.header(ID.CuePoint, cuePointBodyLength(cluster))
    out.uint(ID.CueTime, cluster.timeMs)
    out.header(ID.CueTrackPositions, cueTrackPositionsBodyLength)
    out.uint(ID.CueTrack, trackNumber)
    out.uint(ID.CueClusterPosition, clusterAt, POSITION_WIDTH)
    clusterAt += elementLength(ID.Cluster, cluster.bodyLength)
  }

  if (out.at() - segmentDataAt !== clustersAt) {
    throw new Error('WebM layout drifted.')
  }
  for (const cluster of clusters) {
    writeCluster(out, cluster, parsed, frameTimesMs)
  }
  if (out.at() !== out.bytes.length) {
    throw new Error('WebM layout drifted.')
  }
  return { bytes: out.bytes, durationMs }
}

const writeCluster = (
  out: Writer,
  cluster: Cluster,
  parsed: ParsedWebm,
  frameTimesMs: Float64Array,
) => {
  out.header(ID.Cluster, cluster.bodyLength)
  out.uint(ID.Timecode, cluster.timeMs)
  const blockHeaderLength = sizeLength(parsed.trackNumber) + 3
  for (let index = cluster.firstFrame; index < cluster.endFrame; index++) {
    const frame = parsed.frames[index]!
    const relativeMs = frameTimesMs[index]! - cluster.timeMs
    const blockLength = blockHeaderLength + frame.payload.length
    if (frame.maybeDiscardPadding === undefined) {
      out.header(ID.SimpleBlock, blockLength)
      out.blockHeader(
        parsed.trackNumber,
        relativeMs,
        frame.isKeyframe ? KEYFRAME_FLAG : 0,
      )
      out.raw(frame.payload)
    } else {
      out.header(
        ID.BlockGroup,
        elementLength(ID.Block, blockLength) +
          elementLength(ID.DiscardPadding, frame.maybeDiscardPadding.length),
      )
      out.header(ID.Block, blockLength)
      out.blockHeader(parsed.trackNumber, relativeMs, 0)
      out.raw(frame.payload)
      out.header(ID.DiscardPadding, frame.maybeDiscardPadding.length)
      out.raw(frame.maybeDiscardPadding)
    }
  }
}

const encodeAscii = (text: string): Uint8Array =>
  Uint8Array.from(text, character => character.charCodeAt(0) & 0x7f)

// The rewritten file, or `undefined` when the input is not a WebM holding a
// single Opus track this can read (video, Vorbis, laced blocks, corrupt data):
// such files are left exactly as they are.
export const normalizeWebmOpus = (
  bytes: Uint8Array,
): NormalizedWebm | undefined => {
  try {
    return write(parse(bytes))
  } catch (error) {
    if (error instanceof Malformed || error instanceof RangeError) {
      return undefined
    }
    throw error
  }
}

export const isWebmMimeType = (mimeType: string): boolean => {
  const baseType = (mimeType.split(';')[0] ?? '').trim().toLowerCase()
  return baseType === 'audio/webm' || baseType === 'video/webm'
}

// The duration of a file `normalizeWebmOpus` wrote, read from its first few
// hundred bytes; `undefined` for anything else. Lets the Worker accept a
// browser's rewrite without spending its own CPU repeating it.
export const normalizedWebmDurationMs = (
  bytes: Uint8Array,
): number | undefined => {
  try {
    const ebml = readHeader(bytes, 0)
    if (ebml.id !== ID.Ebml || ebml.size === undefined) {
      return undefined
    }
    const segment = readHeader(bytes, ebml.dataStart + ebml.size)
    if (segment.id !== ID.Segment || segment.size === undefined) {
      return undefined
    }
    let offset = segment.dataStart
    while (offset < bytes.length) {
      const header = readHeader(bytes, offset)
      if (header.id === ID.Cluster || header.size === undefined) {
        return undefined
      }
      const end = header.dataStart + header.size
      if (header.id === ID.Info) {
        let muxingApp = ''
        let maybeDurationMs: number | undefined
        forEachChild(bytes, header.dataStart, end, field => {
          if (field.id === ID.MuxingApp) {
            muxingApp = readAscii(bytes, field.dataStart, field.size!)
          } else if (field.id === ID.Duration && field.size === 8) {
            maybeDurationMs = new DataView(
              bytes.buffer,
              bytes.byteOffset + field.dataStart,
              8,
            ).getFloat64(0)
          }
        })
        return muxingApp === MUXING_APP ? maybeDurationMs : undefined
      }
      offset = end
    }
    return undefined
  } catch (error) {
    if (error instanceof Malformed || error instanceof RangeError) {
      return undefined
    }
    throw error
  }
}

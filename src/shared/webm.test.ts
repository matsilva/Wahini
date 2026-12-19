import { describe, expect, it } from 'vitest'

import {
  isWebmMimeType,
  normalizeWebmOpus,
  normalizedWebmDurationMs,
  opusPacketSamples,
} from './webm'
import {
  PACKETS,
  ascii,
  chromeRecording,
  ebmlHeader,
  packet60ms,
  trackEntry,
} from './webmFixture'

// READING OUTPUT: an independent reader that only accepts known sizes.

interface Node {
  readonly id: number
  readonly start: number
  readonly dataStart: number
  readonly data: Uint8Array
  readonly children: ReadonlyArray<Node>
}

const MASTERS = new Set([
  0x18538067, 0x114d9b74, 0x4dbb, 0x1549a966, 0x1654ae6b, 0xae, 0x1f43b675,
  0x1c53bb6b, 0xbb, 0xb7, 0xa0,
])

const readVint = (bytes: Uint8Array, offset: number, keepMarker: boolean) => {
  const first = bytes[offset]!
  let length = 1
  while (!(first & (0x80 >> (length - 1)))) {
    length++
  }
  let value = keepMarker ? first : first & (0xff >> length)
  for (let index = 1; index < length; index++) {
    value = value * 256 + bytes[offset + index]!
  }
  return { value, length }
}

const readNodes = (bytes: Uint8Array, start: number, end: number) => {
  const nodes: Array<Node> = []
  let offset = start
  while (offset < end) {
    const id = readVint(bytes, offset, true)
    const size = readVint(bytes, offset + id.length, false)
    const dataStart = offset + id.length + size.length
    const dataEnd = dataStart + size.value
    expect(dataEnd).toBeLessThanOrEqual(end)
    nodes.push({
      id: id.value,
      start: offset,
      dataStart,
      data: bytes.subarray(dataStart, dataEnd),
      children: MASTERS.has(id.value)
        ? readNodes(bytes, dataStart, dataEnd)
        : [],
    })
    offset = dataEnd
  }
  return nodes
}

const child = (node: Node, id: number) =>
  node.children.find(candidate => candidate.id === id)!

const children = (node: Node, id: number) =>
  node.children.filter(candidate => candidate.id === id)

const uint = (data: Uint8Array) =>
  data.reduce((value, byte) => value * 256 + byte, 0)

const blocksOf = (segment: Node) =>
  children(segment, 0x1f43b675).flatMap(cluster => {
    const clusterTime = uint(child(cluster, 0xe7).data)
    return children(cluster, 0xa3).map(block => ({
      timeMs:
        clusterTime +
        new DataView(block.data.buffer, block.data.byteOffset).getInt16(1),
      flags: block.data[3]!,
      payload: Array.from(block.data.subarray(4)),
    }))
  })

const readOutput = (bytes: Uint8Array) => {
  const [ebml, segment, ...rest] = readNodes(bytes, 0, bytes.length)
  expect(rest).toEqual([])
  return { ebml: ebml!, segment: segment! }
}

describe('Opus packet durations', () => {
  it('reads the frame size and count from the TOC byte', () => {
    expect(opusPacketSamples(Uint8Array.of(0x18))).toBe(2880) // SILK 60 ms
    expect(opusPacketSamples(Uint8Array.of(0x08))).toBe(960) // SILK 20 ms
    expect(opusPacketSamples(Uint8Array.of(0x78))).toBe(960) // Hybrid 20 ms
    expect(opusPacketSamples(Uint8Array.of(0x80))).toBe(120) // CELT 2.5 ms
    expect(opusPacketSamples(Uint8Array.of(0xf8))).toBe(960) // CELT 20 ms
    expect(opusPacketSamples(Uint8Array.of(0xf9))).toBe(1920) // two frames
    expect(opusPacketSamples(Uint8Array.of(0xfb, 0x03))).toBe(2880) // code 3
  })

  it('rejects packets that are empty or longer than 120 ms', () => {
    expect(opusPacketSamples(new Uint8Array())).toBeUndefined()
    expect(opusPacketSamples(Uint8Array.of(0xfb))).toBeUndefined()
    expect(opusPacketSamples(Uint8Array.of(0xfb, 0x00))).toBeUndefined()
    expect(opusPacketSamples(Uint8Array.of(0x1b, 0x03))).toBeUndefined()
  })
})

describe('normalizing a browser WebM recording', () => {
  const input = chromeRecording()
  const output = normalizeWebmOpus(input)!
  const { ebml, segment } = readOutput(output.bytes)

  it('measures the duration from the audio itself', () => {
    expect(output.durationMs).toBe(PACKETS * 60)
    const duration = child(child(segment, 0x1549a966), 0x4489).data
    expect(
      new DataView(duration.buffer, duration.byteOffset).getFloat64(0),
    ).toBe(PACKETS * 60)
    expect(uint(child(child(segment, 0x1549a966), 0x2ad7b1).data)).toBe(
      1_000_000,
    )
  })

  it('keeps the EBML header and track exactly', () => {
    expect(Array.from(output.bytes.subarray(0, ebmlHeader.length))).toEqual(
      ebmlHeader,
    )
    expect(ebml.id).toBe(0x1a45dfa3)
    expect(Array.from(child(segment, 0x1654ae6b).data)).toEqual(
      trackEntry('A_OPUS'),
    )
  })

  it('keeps every packet, in order, re-timed back to back', () => {
    const blocks = blocksOf(segment)
    expect(blocks.map(block => block.payload)).toEqual(
      Array.from({ length: PACKETS }, (_, index) => packet60ms(index)),
    )
    expect(blocks.map(block => block.timeMs)).toEqual(
      Array.from({ length: PACKETS }, (_, index) => index * 60),
    )
    expect(blocks.every(block => block.flags === 0x80)).toBe(true)
  })

  it('splits the audio into clusters a few seconds long', () => {
    const clusterTimes = children(segment, 0x1f43b675).map(cluster =>
      uint(child(cluster, 0xe7).data),
    )
    expect(clusterTimes).toEqual([0, 5_040, 10_080])
  })

  it('points the SeekHead and Cues at the right elements', () => {
    const at = (position: number) =>
      segment.children.find(node => node.start === segment.dataStart + position)
        ?.id
    for (const seek of children(child(segment, 0x114d9b74), 0x4dbb)) {
      expect(at(uint(child(seek, 0x53ac).data))).toBe(
        uint(child(seek, 0x53ab).data),
      )
    }
    const cuePoints = children(child(segment, 0x1c53bb6b), 0xbb)
    const clusters = children(segment, 0x1f43b675)
    expect(cuePoints).toHaveLength(clusters.length)
    cuePoints.forEach((point, index) => {
      const positions = child(point, 0xb7)
      expect(uint(child(positions, 0xf7).data)).toBe(1)
      expect(segment.dataStart + uint(child(positions, 0xf1).data)).toBe(
        clusters[index]!.start,
      )
      expect(uint(child(point, 0xb3).data)).toBe(
        uint(child(clusters[index]!, 0xe7).data),
      )
    })
  })

  it('puts the index before the audio so a player can seek at once', () => {
    expect(segment.children.map(node => node.id).slice(0, 4)).toEqual([
      0x114d9b74, 0x1549a966, 0x1654ae6b, 0x1c53bb6b,
    ])
  })

  it('gives the same file when run again', () => {
    expect(normalizeWebmOpus(output.bytes)?.bytes).toEqual(output.bytes)
  })

  it('drops a block cut off at the end of a recording', () => {
    const cut = normalizeWebmOpus(chromeRecording({ truncateBy: 2 }))!
    expect(cut.durationMs).toBe((PACKETS - 1) * 60)
    expect(blocksOf(readOutput(cut.bytes).segment)).toHaveLength(PACKETS - 1)
  })

  it('leaves files it cannot read safely untouched', () => {
    expect(normalizeWebmOpus(chromeRecording({ codec: 'A_VORBIS' }))).toBe(
      undefined,
    )
    expect(normalizeWebmOpus(Uint8Array.from(ascii('RIFF....WAVE')))).toBe(
      undefined,
    )
    expect(normalizeWebmOpus(new Uint8Array())).toBe(undefined)
    expect(normalizeWebmOpus(input.subarray(0, 60))).toBe(undefined)
  })
})

describe('recognising a rewritten file', () => {
  it('reads the duration of a file this wrote, from its header alone', () => {
    const output = normalizeWebmOpus(chromeRecording())!
    expect(normalizedWebmDurationMs(output.bytes)).toBe(PACKETS * 60)
    expect(normalizedWebmDurationMs(output.bytes.subarray(0, 400))).toBe(
      PACKETS * 60,
    )
  })

  it('does not mistake a raw recording or other audio for one', () => {
    expect(normalizedWebmDurationMs(chromeRecording())).toBeUndefined()
    expect(normalizedWebmDurationMs(new Uint8Array(16))).toBeUndefined()
    expect(normalizedWebmDurationMs(new Uint8Array())).toBeUndefined()
  })

  it('knows WebM by its content type, codecs or not', () => {
    expect(isWebmMimeType('audio/webm;codecs=opus')).toBe(true)
    expect(isWebmMimeType('Video/WebM')).toBe(true)
    expect(isWebmMimeType('audio/mp4')).toBe(false)
  })
})

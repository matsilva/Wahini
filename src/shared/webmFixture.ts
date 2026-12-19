// Test input: WebM the way Chrome's MediaRecorder writes it, with unknown
// sizes, no Duration or Cues, and capture-clock timestamps.

const UNKNOWN_SIZE = [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]

const idBytes = (id: number): Array<number> => {
  const bytes: Array<number> = []
  for (let rest = id; rest > 0; rest = Math.floor(rest / 256)) {
    bytes.unshift(rest % 256)
  }
  return bytes
}

const sizeBytes = (size: number): Array<number> => {
  if (size < 0x7f) {
    return [0x80 | size]
  }
  if (size < 0x3fff) {
    return [0x40 | (size >> 8), size & 0xff]
  }
  return [0x20 | (size >> 16), (size >> 8) & 0xff, size & 0xff]
}

const el = (id: number, body: ReadonlyArray<number>): Array<number> => [
  ...idBytes(id),
  ...sizeBytes(body.length),
  ...body,
]

const unknownSized = (id: number, body: ReadonlyArray<number>) => [
  ...idBytes(id),
  ...UNKNOWN_SIZE,
  ...body,
]

export const ascii = (text: string) => Array.from(text, c => c.charCodeAt(0))

const opusHead = [
  ...ascii('OpusHead'),
  1, // version
  1, // channels
  0x38,
  0x01, // pre-skip 312
  0x80,
  0xbb,
  0,
  0, // 48 kHz
  0,
  0,
  0, // gain, mapping family
]

export const trackEntry = (codec: string, type = 2) =>
  el(0xae, [
    ...el(0xd7, [1]),
    ...el(0x73c5, [0x12, 0x34]),
    ...el(0x83, [type]),
    ...el(0x86, ascii(codec)),
    ...el(0x63a2, opusHead),
    ...el(0xe1, [...el(0xb5, [0x47, 0x3b, 0x80, 0]), ...el(0x9f, [1])]),
  ])

export const ebmlHeader = el(0x1a45dfa3, [
  ...el(0x4282, ascii('webm')),
  ...el(0x4287, [4]),
  ...el(0x4285, [2]),
])

const info = el(0x1549a966, [
  ...el(0x2ad7b1, [0x0f, 0x42, 0x40]),
  ...el(0x4d80, ascii('Chrome')),
  ...el(0x5741, ascii('Chrome')),
])

// 60 ms SILK packet: TOC config 3, one frame. Each payload is unique so the
// test can follow it through the rewrite.
export const packet60ms = (index: number) => [
  0x18,
  index & 0xff,
  index >> 8,
  0xaa,
]

const simpleBlock = (relativeMs: number, payload: ReadonlyArray<number>) =>
  el(0xa3, [
    0x81,
    (relativeMs >> 8) & 0xff,
    relativeMs & 0xff,
    0x80,
    ...payload,
  ])

// The capture-clock stamps Chrome writes: 40 and 80 ms apart in turn.
const jitteredTimeMs = (index: number) =>
  Math.floor(index / 2) * 120 + (index % 2 === 0 ? 0 : 40)

export const PACKETS = 250 // 15 s of audio

export const chromeRecording = ({
  codec = 'A_OPUS',
  truncateBy = 0,
}: { codec?: string; truncateBy?: number } = {}) => {
  const clusters: Array<number> = []
  for (let start = 0; start < PACKETS; start += 100) {
    const clusterTime = jitteredTimeMs(start)
    const blocks: Array<number> = []
    for (let index = start; index < Math.min(start + 100, PACKETS); index++) {
      blocks.push(
        ...simpleBlock(jitteredTimeMs(index) - clusterTime, packet60ms(index)),
      )
    }
    clusters.push(
      ...unknownSized(0x1f43b675, [
        ...el(0xe7, [(clusterTime >> 8) & 0xff, clusterTime & 0xff]),
        ...blocks,
      ]),
    )
  }
  const bytes = Uint8Array.from([
    ...ebmlHeader,
    ...unknownSized(0x18538067, [
      ...info,
      ...el(0x1654ae6b, trackEntry(codec)),
      ...clusters,
    ]),
  ])
  return bytes.subarray(0, bytes.length - truncateBy)
}

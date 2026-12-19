// 16-bit PCM WAV: the one audio format every phone, editing app and DAW
// imports. Used to hand out takes recorded as WebM or Ogg.

const HEADER_BYTES = 44
const BYTES_PER_SAMPLE = 2

const toInt16 = (sample: number): number => {
  const clamped = Math.max(-1, Math.min(1, Number.isNaN(sample) ? 0 : sample))
  return clamped < 0
    ? Math.round(clamped * 0x8000)
    : Math.round(clamped * 0x7fff)
}

export const encodeWav = (
  channels: ReadonlyArray<Float32Array>,
  sampleRate: number,
): Uint8Array<ArrayBuffer> => {
  const channelCount = Math.max(1, channels.length)
  const frameCount = channels[0]?.length ?? 0
  const dataBytes = frameCount * channelCount * BYTES_PER_SAMPLE
  const buffer = new ArrayBuffer(HEADER_BYTES + dataBytes)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, text: string) =>
    text
      .split('')
      .forEach((character, index) =>
        view.setUint8(offset + index, character.charCodeAt(0)),
      )

  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channelCount, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channelCount * BYTES_PER_SAMPLE, true)
  view.setUint16(32, channelCount * BYTES_PER_SAMPLE, true)
  view.setUint16(34, 8 * BYTES_PER_SAMPLE, true)
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)

  channels.forEach((samples, channelIndex) =>
    samples
      .subarray(0, frameCount)
      .forEach((sample, frame) =>
        view.setInt16(
          HEADER_BYTES +
            (frame * channelCount + channelIndex) * BYTES_PER_SAMPLE,
          toInt16(sample),
          true,
        ),
      ),
  )
  return new Uint8Array(buffer)
}

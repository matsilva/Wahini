import { describe, expect, it } from 'vitest'

import { encodeWav } from './wav'

const ascii = (bytes: Uint8Array, offset: number, length: number): string =>
  new TextDecoder().decode(bytes.subarray(offset, offset + length))

describe('WAV encoding', () => {
  it('writes a 16-bit PCM header and interleaves the channels', () => {
    const left = new Float32Array([0, 1, -1])
    const right = new Float32Array([0.5, -0.5, 2])
    const wav = encodeWav([left, right], 48_000)
    const view = new DataView(wav.buffer)

    expect(wav.byteLength).toBe(44 + 3 * 2 * 2)
    expect(ascii(wav, 0, 4)).toBe('RIFF')
    expect(view.getUint32(4, true)).toBe(wav.byteLength - 8)
    expect(ascii(wav, 8, 8)).toBe('WAVEfmt ')
    expect(view.getUint16(20, true)).toBe(1)
    expect(view.getUint16(22, true)).toBe(2)
    expect(view.getUint32(24, true)).toBe(48_000)
    expect(view.getUint32(28, true)).toBe(48_000 * 4)
    expect(view.getUint16(32, true)).toBe(4)
    expect(view.getUint16(34, true)).toBe(16)
    expect(ascii(wav, 36, 4)).toBe('data')
    expect(view.getUint32(40, true)).toBe(12)

    const samples = Array.from({ length: 6 }, (_, index) =>
      view.getInt16(44 + index * 2, true),
    )
    expect(samples).toEqual([0, 16384, 32767, -16384, -32768, 32767])
  })

  it('writes an empty but valid file for silence of no length', () => {
    const wav = encodeWav([new Float32Array(0)], 44_100)
    expect(wav.byteLength).toBe(44)
    expect(new DataView(wav.buffer).getUint16(22, true)).toBe(1)
  })
})

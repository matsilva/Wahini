import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import { normalizeWebmOpus } from '../shared/webm'
import { PACKETS, chromeRecording } from '../shared/webmFixture'
import {
  MAX_REWRITE_BYTES,
  PLAYBACK_METADATA_KEY,
  PLAYBACK_METADATA_VERSION,
  needsRepair,
  playableAudio,
} from './playableAudio'

describe('preparing take audio', () => {
  it('rewrites a raw browser recording', () => {
    const original = chromeRecording()
    const audio = playableAudio('audio/webm', original)
    expect(audio.wasRewritten).toBe(true)
    expect(audio.bytes).toEqual(normalizeWebmOpus(original)!.bytes)
    expect(audio.maybeDurationMs).toEqual(Option.some(PACKETS * 60))
  })

  it('takes a file the browser already rewrote as it is', () => {
    const rewritten = normalizeWebmOpus(chromeRecording())!.bytes
    const audio = playableAudio('audio/webm', rewritten)
    expect(audio.wasRewritten).toBe(false)
    expect(audio.bytes).toBe(rewritten)
    expect(audio.maybeDurationMs).toEqual(Option.some(PACKETS * 60))
  })

  it('leaves other formats alone', () => {
    const wav = new Uint8Array(32)
    expect(playableAudio('audio/wav', wav)).toEqual({
      bytes: wav,
      maybeDurationMs: Option.none(),
      wasRewritten: false,
    })
  })
})

describe('deciding which stored takes to repair', () => {
  const marked = { [PLAYBACK_METADATA_KEY]: PLAYBACK_METADATA_VERSION }

  it('repairs WebM stored before the rewrite existed', () => {
    expect(needsRepair('audio/webm', { size: 1_000, customMetadata: {} })).toBe(
      true,
    )
    expect(needsRepair('video/webm', { size: 1_000 })).toBe(true)
  })

  it('skips takes already handled, other formats and files too big for the Worker', () => {
    expect(
      needsRepair('audio/webm', { size: 1_000, customMetadata: marked }),
    ).toBe(false)
    expect(needsRepair('audio/mp4', { size: 1_000 })).toBe(false)
    expect(needsRepair('audio/webm', { size: MAX_REWRITE_BYTES + 1 })).toBe(
      false,
    )
  })
})

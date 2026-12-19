// Prepares take audio so it streams and seeks smoothly in every browser,
// Safari included. Today that means rewriting browser-recorded WebM/Opus
// (see ../shared/webm.ts); other formats are stored as they come.

import { Option } from 'effect'

import {
  isWebmMimeType,
  normalizeWebmOpus,
  normalizedWebmDurationMs,
} from '../shared/webm'

// NOTE: R2 custom metadata on an audio object that has been through
// `playableAudio`. Takes stored before it existed lack it and are repaired the
// first time they are streamed. Bump the value to repair everything again.
export const PLAYBACK_METADATA_KEY = 'playback'
export const PLAYBACK_METADATA_VERSION = '1'

export const playbackMetadata: Record<string, string> = {
  [PLAYBACK_METADATA_KEY]: PLAYBACK_METADATA_VERSION,
}

// NOTE: Workers on the free plan get 10 ms of CPU per request. The rewrite
// costs about 1 ms per 2.5 MB warm and a few times that in a cold isolate, so
// the Worker only does it for files up to this size: about 7 minutes of audio
// at the ~160 kbps browsers record. The app rewrites larger recordings in the
// browser before uploading them (src/api.ts), so only old takes and files
// sent by agents can stay as they are.
export const MAX_REWRITE_BYTES = 8 * 1024 * 1024

export interface PlayableAudio {
  readonly bytes: Uint8Array
  readonly maybeDurationMs: Option.Option<number>
  readonly wasRewritten: boolean
}

const canRewrite = (mimeType: string, sizeBytes: number): boolean =>
  isWebmMimeType(mimeType) && sizeBytes <= MAX_REWRITE_BYTES

export const playableAudio = (
  mimeType: string,
  bytes: Uint8Array,
): PlayableAudio => {
  if (!isWebmMimeType(mimeType)) {
    return { bytes, maybeDurationMs: Option.none(), wasRewritten: false }
  }
  const maybeAlreadyDone = Option.fromUndefinedOr(
    normalizedWebmDurationMs(bytes),
  )
  const normalized =
    Option.isNone(maybeAlreadyDone) && canRewrite(mimeType, bytes.byteLength)
      ? normalizeWebmOpus(bytes)
      : undefined
  return normalized === undefined
    ? {
        bytes,
        maybeDurationMs: Option.map(maybeAlreadyDone, Math.round),
        wasRewritten: false,
      }
    : {
        bytes: normalized.bytes,
        maybeDurationMs: Option.some(Math.round(normalized.durationMs)),
        wasRewritten: true,
      }
}

// Whether a stored audio object predates `playableAudio` and could be
// improved by it.
export const needsRepair = (
  mimeType: string,
  object: Pick<R2Object, 'size' | 'customMetadata'>,
): boolean =>
  canRewrite(mimeType, object.size) &&
  object.customMetadata?.[PLAYBACK_METADATA_KEY] !== PLAYBACK_METADATA_VERSION

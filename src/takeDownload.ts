// Turns a take into a file on the artist's device: fetch the stored audio,
// convert it to WAV when its format would not import into phone and social
// apps, then save it or hand it to the system share sheet.

import { Array, Data, Duration, Effect, Option, Predicate } from 'effect'
import { HttpClient } from 'effect/http'
import { Http } from 'foldkit'

import { takeAudioPath } from './shared/api'
import { type TakeId } from './shared/domain'
import {
  type TakeFileNameParts,
  baseMimeType,
  fileExtension,
  isPortableAudio,
  takeFileName,
} from './shared/takeFile'
import { encodeWav } from './wav'

export class TakeFileFailed extends Data.TaggedError('TakeFileFailed')<{
  readonly message: string
}> {}

export interface TakeFile {
  readonly file: File
  readonly maybeNote: Option.Option<string>
}

export interface TakeFileRequest extends TakeFileNameParts {
  readonly takeId: TakeId
  readonly mimeType: string
}

// 48 kHz is the native rate of Opus and of video on Instagram and TikTok.
const WAV_SAMPLE_RATE = 48_000

const fetchAudio = (takeId: TakeId) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.get(
      `${window.location.origin}${takeAudioPath(takeId)}`,
    )
    if (response.status !== 200) {
      return yield* new TakeFileFailed({
        message: 'Could not fetch the audio. Try again.',
      })
    }
    return yield* response.arrayBuffer
  }).pipe(
    Effect.provide(Http.layer),
    Effect.catchTag('HttpClientError', () =>
      Effect.fail(
        new TakeFileFailed({
          message:
            'No connection to the server. Check your signal and try again.',
        }),
      ),
    ),
  )

// NOTE: decodeAudioData detaches the buffer it is given, so it gets a copy and
// the original bytes stay usable as the fallback.
const convertToWav = (bytes: ArrayBuffer) =>
  Effect.tryPromise(async () => {
    const context = new OfflineAudioContext({
      numberOfChannels: 1,
      length: 1,
      sampleRate: WAV_SAMPLE_RATE,
    })
    const decoded = await context.decodeAudioData(bytes.slice(0))
    return encodeWav(
      Array.makeBy(decoded.numberOfChannels, channel =>
        decoded.getChannelData(channel),
      ),
      decoded.sampleRate,
    )
  })

const originalFile = (bytes: ArrayBuffer, request: TakeFileRequest): File =>
  new File([bytes], takeFileName(request, fileExtension(request.mimeType)), {
    type: baseMimeType(request.mimeType),
  })

export const prepareTakeFile = (
  request: TakeFileRequest,
): Effect.Effect<TakeFile, TakeFileFailed> =>
  Effect.gen(function* () {
    const bytes = yield* fetchAudio(request.takeId)
    if (isPortableAudio(request.mimeType)) {
      return { file: originalFile(bytes, request), maybeNote: Option.none() }
    }
    return yield* convertToWav(bytes).pipe(
      Effect.map((wav): TakeFile => ({
        file: new File([wav], takeFileName(request, 'wav'), {
          type: 'audio/wav',
        }),
        maybeNote: Option.none(),
      })),
      Effect.orElseSucceed((): TakeFile => ({
        file: originalFile(bytes, request),
        maybeNote: Option.some(
          `This browser can’t convert ${fileExtension(request.mimeType).toUpperCase()} audio, so this is the original file. Download in Chrome or Firefox to get a WAV.`,
        ),
      })),
    )
  })

export const canShareFile = (file: File): boolean =>
  Predicate.isFunction(navigator.canShare) &&
  Predicate.isFunction(navigator.share) &&
  navigator.canShare({ files: [file] })

// NOTE: Safari starts the download after the click returns, so the object URL
// stays alive for a while before it is released.
const OBJECT_URL_LIFETIME = Duration.minutes(1)

export const saveFile = (file: File): Effect.Effect<void> =>
  Effect.acquireUseRelease(
    Effect.sync(() => URL.createObjectURL(file)),
    url =>
      Effect.sync(() => {
        const link = document.createElement('a')
        link.href = url
        link.download = file.name
        link.rel = 'noopener'
        link.style.display = 'none'
        document.body.append(link)
        link.click()
        link.remove()
      }).pipe(Effect.andThen(Effect.sleep(OBJECT_URL_LIFETIME))),
    url => Effect.sync(() => URL.revokeObjectURL(url)),
  )

class ShareCancelled extends Data.TaggedError('ShareCancelled') {}

export type ShareOutcome = 'Shared' | 'Cancelled'

export const shareFile = (
  file: File,
): Effect.Effect<ShareOutcome, TakeFileFailed> =>
  Effect.tryPromise({
    try: () => navigator.share({ files: [file], title: file.name }),
    catch: error =>
      error instanceof DOMException && error.name === 'AbortError'
        ? new ShareCancelled()
        : new TakeFileFailed({
            message: 'Sharing didn’t work here. Use Save file instead.',
          }),
  }).pipe(
    Effect.as<ShareOutcome>('Shared'),
    Effect.catchTag('ShareCancelled', () =>
      Effect.succeed<ShareOutcome>('Cancelled'),
    ),
  )

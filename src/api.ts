import { Effect, Option, Predicate, Schema } from 'effect'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { HttpApiClient } from 'effect/http-api'
import { Http } from 'foldkit'

import {
  AudeticApi,
  UploadedTake,
  profilePhotoPath,
  takeUploadPath,
} from './shared/api'
import { Profile, type SongId, type TakeSource } from './shared/domain'
import { isWebmMimeType, normalizeWebmOpus } from './shared/webm'

export type ApiClient = HttpApiClient.ForApi<typeof AudeticApi>

const origin = Effect.sync(() => window.location.origin)

export const withApi = <A, E, R>(
  useClient: (client: ApiClient) => Effect.Effect<A, E, R>,
) =>
  origin.pipe(
    Effect.flatMap(baseUrl => HttpApiClient.make(AudeticApi, { baseUrl })),
    Effect.flatMap(useClient),
    Effect.provide(Http.layer),
  )

const MessageBody = Schema.Struct({ message: Schema.String })
const ErrorBody = Schema.Struct({ error: Schema.String })

export const describeFailure = (error: unknown): string => {
  if (Predicate.hasProperty(error, '_tag')) {
    if (error._tag === 'NotSignedIn') {
      return 'Sign in to continue.'
    }
    if (error._tag === 'NotAllowed') {
      return 'Only the artist can do that.'
    }
    if (error._tag === 'NotFound') {
      return 'That no longer exists.'
    }
    // NOTE: Only our own errors carry messages meant for people; transport and
    // decoding errors carry developer detail.
    const isOwnError =
      error._tag === 'Invalid' ||
      error._tag === 'Conflict' ||
      error._tag === 'UploadFailed'
    if (isOwnError && Schema.is(MessageBody)(error)) {
      return error.message
    }
  }
  return 'No connection to the server. Check your signal and try again.'
}

// UPLOAD

export type UploadTarget =
  | { readonly _tag: 'ExistingSong'; readonly songId: SongId }
  | { readonly _tag: 'NewSong'; readonly title: string }

export interface TakeUpload {
  readonly audio: Blob
  readonly target: UploadTarget
  readonly source: TakeSource
  readonly maybeDurationMs: Option.Option<number>
}

class UploadFailed extends Schema.TaggedError<UploadFailed>()('UploadFailed', {
  message: Schema.String,
}) {}

const uploadParams = (upload: TakeUpload): Record<string, string> => ({
  source: upload.source,
  ...(upload.target._tag === 'ExistingSong'
    ? { songId: upload.target.songId }
    : { title: upload.target.title }),
  ...Option.match(upload.maybeDurationMs, {
    onNone: () => ({}),
    onSome: durationMs => ({ durationMs: `${Math.round(durationMs)}` }),
  }),
})

const contentTypeOf = (audio: Blob): string =>
  audio.type === '' ? 'audio/webm' : audio.type

// NOTE: Browsers record WebM that Safari stutters through (see
// shared/webm.ts). The rewrite runs here, where CPU is free, so the Worker
// only has to recognise the result; it costs a few milliseconds per minute of
// audio and leaves the sound untouched.
const playableUpload = (contentType: string, original: Uint8Array) => {
  const maybeNormalized = isWebmMimeType(contentType)
    ? Option.fromUndefinedOr(normalizeWebmOpus(original))
    : Option.none()
  return {
    bytes: Option.match(maybeNormalized, {
      onNone: () => original,
      onSome: ({ bytes }) => bytes,
    }),
    maybeDurationMs: Option.map(
      maybeNormalized,
      ({ durationMs }) => durationMs,
    ),
  }
}

export const uploadTake = (upload: TakeUpload) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const baseUrl = yield* origin
    const original = new Uint8Array(
      yield* Effect.promise(() => upload.audio.arrayBuffer()),
    )
    const contentType = contentTypeOf(upload.audio)
    const audio = playableUpload(contentType, original)
    const request = HttpClientRequest.post(`${baseUrl}${takeUploadPath}`).pipe(
      HttpClientRequest.setUrlParams(
        uploadParams({
          ...upload,
          maybeDurationMs: Option.orElse(
            upload.maybeDurationMs,
            () => audio.maybeDurationMs,
          ),
        }),
      ),
      HttpClientRequest.bodyUint8Array(audio.bytes, contentType),
    )
    const response = yield* client.execute(request)
    if (response.status !== 201) {
      const maybeMessage = yield* HttpClientResponse.schemaBodyJson(ErrorBody)(
        response,
      ).pipe(
        Effect.map(body => Option.some(body.error)),
        Effect.orElseSucceed(() => Option.none<string>()),
      )
      return yield* new UploadFailed({
        message: Option.getOrElse(maybeMessage, () => 'Upload failed.'),
      })
    }
    return yield* HttpClientResponse.schemaBodyJson(UploadedTake)(response)
  }).pipe(Effect.provide(Http.layer))

// PROFILE PHOTO

// Sends an image already shrunk by ./photoResize.ts. Answers with the saved
// profile, whose `maybePhotoUrl` names the new photo.
export const uploadProfilePhoto = (image: Blob) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const baseUrl = yield* origin
    const bytes = new Uint8Array(
      yield* Effect.promise(() => image.arrayBuffer()),
    )
    const response = yield* client.execute(
      HttpClientRequest.put(`${baseUrl}${profilePhotoPath}`).pipe(
        HttpClientRequest.bodyUint8Array(bytes, image.type || 'image/jpeg'),
      ),
    )
    if (response.status !== 200) {
      const maybeMessage = yield* HttpClientResponse.schemaBodyJson(ErrorBody)(
        response,
      ).pipe(
        Effect.map(body => Option.some(body.error)),
        Effect.orElseSucceed(() => Option.none<string>()),
      )
      return yield* new UploadFailed({
        message: Option.getOrElse(
          maybeMessage,
          () => 'The photo didn’t upload.',
        ),
      })
    }
    return yield* HttpClientResponse.schemaBodyJson(Profile)(response)
  }).pipe(Effect.provide(Http.layer))

// NOTE: Uploaded files report no duration until the browser reads their metadata.
export const readAudioDuration = (audio: Blob) =>
  Effect.callback<Option.Option<number>>(resume => {
    const url = URL.createObjectURL(audio)
    const element = new Audio()
    element.preload = 'metadata'
    const finish = (maybeDuration: Option.Option<number>) => {
      URL.revokeObjectURL(url)
      resume(Effect.succeed(maybeDuration))
    }
    element.addEventListener('loadedmetadata', () =>
      finish(
        Number.isFinite(element.duration)
          ? Option.some(element.duration * 1000)
          : Option.none(),
      ),
    )
    element.addEventListener('error', () => finish(Option.none()))
    element.src = url
    return Effect.sync(() => URL.revokeObjectURL(url))
  })

import { Effect, Layer, Option, Schema, String } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { UploadedTake, takeUploadPath } from '../shared/api'
import { SongId, type Take, TakeId, TakeSource } from '../shared/domain'
import { fileExtension, takeFileName } from '../shared/takeFile'
import { isValidAudioLink } from './audioLinks'
import { isArtist, requireArtist } from './auth'
import { Env } from './env'
import { needsRepair, playableAudio, playbackMetadata } from './playableAudio'
import { Store } from './store'
import * as Studio from './studio'

const encodeUploadedTake = Schema.encodeSync(UploadedTake)

const jsonError = (status: number, message: string) =>
  HttpServerResponse.jsonUnsafe({ error: message }, { status })

const UploadQuery = Schema.Struct({
  songId: Schema.optionalKey(SongId),
  title: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(TakeSource),
  durationMs: Schema.optionalKey(Schema.NumberFromString),
  label: Schema.optionalKey(Schema.String),
})

const uploadTake = Effect.gen(function* () {
  yield* requireArtist
  const request = yield* HttpServerRequest.HttpServerRequest
  const query = yield* HttpServerRequest.schemaSearchParams(UploadQuery)
  const contentType = request.headers['content-type']

  // NOTE: Refuse what is certainly wrong before reading the body.
  if (Option.isNone(Studio.audioMimeType(contentType))) {
    return jsonError(415, 'Send an audio file.')
  }
  const declaredLength = Number(request.headers['content-length'] ?? '0')
  if (declaredLength > Studio.MAX_UPLOAD_BYTES) {
    return jsonError(413, Studio.tooLarge.message)
  }

  const uploaded = yield* Studio.addTake({
    maybeSongId: Option.fromUndefinedOr(query.songId),
    maybeTitle: Option.fromUndefinedOr(query.title),
    mimeType: contentType,
    audio: yield* request.arrayBuffer,
    source: query.source ?? 'Upload',
    maybeDurationMs: Option.fromUndefinedOr(query.durationMs),
    maybeLabel: Option.fromUndefinedOr(query.label),
  })
  return yield* HttpServerResponse.json(encodeUploadedTake(uploaded), {
    status: 201,
  })
}).pipe(
  Effect.catchTags({
    NotSignedIn: () => Effect.succeed(jsonError(401, 'Sign in first.')),
    NotAllowed: () => Effect.succeed(jsonError(403, 'Artists only.')),
    NotFound: () =>
      Effect.succeed(jsonError(404, 'That song no longer exists.')),
    UploadRejected: ({ status, message }) =>
      Effect.succeed(jsonError(status, message)),
    SchemaError: () => Effect.succeed(jsonError(400, 'Bad upload request.')),
  }),
  Effect.catch(() => Effect.succeed(jsonError(500, 'Upload failed.'))),
)

export type RangeRequest =
  | { readonly _tag: 'Whole' }
  | {
      readonly _tag: 'Partial'
      readonly offset: number
      readonly length: number
    }
  | { readonly _tag: 'Unsatisfiable' }

const whole: RangeRequest = { _tag: 'Whole' }

// NOTE: Browsers seek audio with single byte ranges. A header this cannot
// read (multiple ranges, other units) is ignored and the whole file is sent,
// as RFC 9110 allows; a readable range that starts past the end gets 416.
export const parseRange = (
  header: string | undefined,
  size: number,
): RangeRequest => {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String.trim(header ?? ''))
  if (match === null) {
    return whole
  }
  const [, startText = '', endText = ''] = match
  if (startText === '' && endText === '') {
    return whole
  }
  if (startText === '') {
    const suffix = Math.min(Number(endText), size)
    return suffix === 0
      ? { _tag: 'Unsatisfiable' }
      : { _tag: 'Partial', offset: size - suffix, length: suffix }
  }
  const start = Number(startText)
  const end = endText === '' ? size - 1 : Math.min(Number(endText), size - 1)
  if (start >= size) {
    return { _tag: 'Unsatisfiable' }
  }
  if (start > end) {
    return whole
  }
  return { _tag: 'Partial', offset: start, length: end - start + 1 }
}

// NOTE: `filename` is an ASCII fallback for old clients; `filename*` carries
// the real UTF-8 name (RFC 6266).
export const attachmentDisposition = (fileName: string): string => {
  const asciiName = fileName
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/["\\]/g, '')
    .trim()
  const encodedName = encodeURIComponent(fileName).replace(
    /['()*]/g,
    character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `attachment; filename="${asciiName === '' ? 'take' : asciiName}"; filename*=UTF-8''${encodedName}`
}

const wantsDownload = (url: string): boolean =>
  new URL(url, 'http://localhost').searchParams.has('download')

const SignedLinkQuery = Schema.Struct({
  expires: Schema.String,
  signature: Schema.String,
})

// Whether the request carries a signed link for this take, and if so whether
// it is valid and unexpired.
const signedLinkStatus = (takeId: TakeId) =>
  Effect.gen(function* () {
    const maybeLink = yield* HttpServerRequest.schemaSearchParams(
      SignedLinkQuery,
    ).pipe(Effect.option)
    if (Option.isNone(maybeLink)) {
      return 'Absent' as const
    }
    const { expires, signature } = maybeLink.value
    return (yield* isValidAudioLink(takeId, expires, signature))
      ? ('Valid' as const)
      : ('Invalid' as const)
  })

const unsatisfiable = (size: number) =>
  HttpServerResponse.empty({
    status: 416,
    headers: { 'accept-ranges': 'bytes', 'content-range': `bytes */${size}` },
  })

const cancelBody = (object: R2ObjectBody) =>
  Effect.promise(() => object.body.cancel().catch(() => undefined))

type ServedRange = Exclude<RangeRequest, { readonly _tag: 'Unsatisfiable' }>

const withRangeHeaders = (
  baseHeaders: Headers,
  range: ServedRange,
  size: number,
  maybeEtag: string | undefined,
) => {
  const headers = new Headers(baseHeaders)
  if (maybeEtag !== undefined) {
    headers.set('etag', maybeEtag)
  }
  if (range._tag === 'Partial') {
    headers.set('content-length', `${range.length}`)
    headers.set(
      'content-range',
      `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`,
    )
  } else {
    headers.set('content-length', `${size}`)
  }
  return { headers, status: range._tag === 'Partial' ? 206 : 200 }
}

// NOTE: The R2 body goes out as the raw Response. Converting it to an Effect
// stream would turn it into a stream of unknown length, which the Workers
// runtime sends chunked without Content-Length; browsers then cannot learn the
// file size, and seeking audio breaks.
const audioFromObject = (
  object: R2ObjectBody,
  range: ServedRange,
  baseHeaders: Headers,
) => {
  const { headers, status } = withRangeHeaders(
    baseHeaders,
    range,
    object.size,
    object.httpEtag,
  )
  return HttpServerResponse.raw(
    new Response(object.body, { status, headers }),
    {
      status,
    },
  )
}

interface Found {
  readonly range: ServedRange
  readonly object: R2ObjectBody
}

interface AudioBytes {
  readonly bytes: Uint8Array
  readonly maybeEtag: string | undefined
}

const audioFromBytes = (
  audio: AudioBytes,
  rangeHeader: string | undefined,
  baseHeaders: Headers,
) => {
  const size = audio.bytes.byteLength
  const range = parseRange(rangeHeader, size)
  if (range._tag === 'Unsatisfiable') {
    return unsatisfiable(size)
  }
  const { headers, status } = withRangeHeaders(
    baseHeaders,
    range,
    size,
    audio.maybeEtag,
  )
  const body =
    range._tag === 'Partial'
      ? audio.bytes.slice(range.offset, range.offset + range.length)
      : audio.bytes
  return HttpServerResponse.raw(new Response(body, { status, headers }), {
    status,
  })
}

// Brings a take stored before `playableAudio` existed up to date, once: the
// rewritten audio replaces the old in R2 (only if nobody changed it
// meanwhile) and D1 learns its new size. Returns the audio to serve now, or
// None when anything went wrong, in which case what R2 holds is served.
const repairStoredAudio = (take: Take, audioKey: string) =>
  Effect.gen(function* () {
    const env = yield* Env
    const store = yield* Store
    const stored = yield* Effect.tryPromise(() => env.AUDIO.get(audioKey))
    if (stored === null) {
      return Option.none<AudioBytes>()
    }
    const original = new Uint8Array(
      yield* Effect.tryPromise(() => stored.arrayBuffer()),
    )
    const audio = playableAudio(take.mimeType, original)
    const written = yield* Effect.tryPromise(() =>
      env.AUDIO.put(audioKey, audio.bytes, {
        httpMetadata: stored.httpMetadata ?? { contentType: take.mimeType },
        customMetadata: { ...stored.customMetadata, ...playbackMetadata },
        onlyIf: { etagMatches: stored.etag },
      }),
    )
    if (written !== null && audio.wasRewritten) {
      yield* store.replaceTakeAudio(
        take.id,
        audio.bytes.byteLength,
        audio.maybeDurationMs,
      )
    }
    // NOTE: When the put lost a race, another request wrote the very same
    // bytes; only their ETag is unknown here, so none is sent.
    return Option.some<AudioBytes>({
      bytes: audio.bytes,
      maybeEtag:
        written?.httpEtag ?? (audio.wasRewritten ? undefined : stored.httpEtag),
    })
  }).pipe(
    Effect.catchCause(cause =>
      Effect.logWarning('Could not repair take audio', cause).pipe(
        Effect.as(Option.none<AudioBytes>()),
      ),
    ),
  )

const streamTake = Effect.gen(function* () {
  const env = yield* Env
  const store = yield* Store
  const request = yield* HttpServerRequest.HttpServerRequest
  const params = yield* HttpRouter.schemaPathParams(
    Schema.Struct({ takeId: TakeId }),
  )

  const maybeStored = yield* store.findTake(params.takeId)
  if (Option.isNone(maybeStored)) {
    return jsonError(404, 'Take not found.')
  }
  const { take, song, audioKey } = maybeStored.value

  const linkStatus = yield* signedLinkStatus(params.takeId)
  const viewerIsArtist = linkStatus === 'Valid' || (yield* isArtist)
  const isPublic =
    song.status === 'Released' &&
    Option.contains(song.maybePrimaryTakeId, take.id)
  if (!viewerIsArtist && !isPublic) {
    return linkStatus === 'Invalid'
      ? jsonError(403, 'This audio link is invalid or has expired.')
      : jsonError(404, 'Take not found.')
  }

  const headers = new Headers({
    'content-type': take.mimeType,
    'accept-ranges': 'bytes',
    'cache-control': viewerIsArtist
      ? 'private, max-age=0'
      : 'public, max-age=300',
  })
  if (wantsDownload(request.url)) {
    headers.set(
      'content-disposition',
      attachmentDisposition(
        takeFileName(
          {
            songTitle: song.title,
            takeNumber: take.number,
            maybeLabel: take.maybeLabel,
          },
          fileExtension(take.mimeType),
        ),
      ),
    )
  }
  const rangeHeader = request.headers['range']

  const fetchStored = (size: number) =>
    Effect.gen(function* () {
      const range = parseRange(rangeHeader, size)
      if (range._tag === 'Unsatisfiable') {
        return Option.none<Found>()
      }
      const object = yield* Effect.promise(() =>
        env.AUDIO.get(
          audioKey,
          range._tag === 'Partial'
            ? { range: { offset: range.offset, length: range.length } }
            : {},
        ),
      )
      return Option.map(Option.fromNullOr(object), (found): Found => ({
        range,
        object: found,
      }))
    })

  const maybeFirst = yield* fetchStored(take.sizeBytes)
  if (Option.isSome(maybeFirst)) {
    const { range, object } = maybeFirst.value
    if (needsRepair(take.mimeType, object)) {
      yield* cancelBody(object)
      const maybeRepaired = yield* repairStoredAudio(take, audioKey)
      if (Option.isSome(maybeRepaired)) {
        return audioFromBytes(maybeRepaired.value, rangeHeader, headers)
      }
    } else if (object.size === take.sizeBytes) {
      return audioFromObject(object, range, headers)
    } else {
      yield* cancelBody(object)
    }
  }

  // NOTE: The range was unreadable against the size D1 has, the bytes in R2
  // changed size since, or a repair failed: ask R2 for the real size and
  // answer against that.
  const head = yield* Effect.promise(() => env.AUDIO.head(audioKey))
  if (head === null) {
    return jsonError(404, 'Audio missing.')
  }
  const maybeRetry = yield* fetchStored(head.size)
  if (Option.isNone(maybeRetry)) {
    return parseRange(rangeHeader, head.size)._tag === 'Unsatisfiable'
      ? unsatisfiable(head.size)
      : jsonError(404, 'Audio missing.')
  }
  return audioFromObject(
    maybeRetry.value.object,
    maybeRetry.value.range,
    headers,
  )
}).pipe(
  Effect.catchTag('SchemaError', () =>
    Effect.succeed(jsonError(404, 'Take not found.')),
  ),
)

export const AudioRoutes = Layer.mergeAll(
  HttpRouter.add('POST', takeUploadPath, uploadTake),
  HttpRouter.add('GET', '/api/takes/:takeId/audio', streamTake),
)

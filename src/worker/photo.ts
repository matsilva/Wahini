// The band photo's bytes: the artist uploads one (PUT, the image as the body)
// and anyone can fetch it at the profile's `maybePhotoUrl`. A new photo gets
// a new URL, so it is cached for good.

import { Effect, Layer, Schema } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import {
  MAX_PHOTO_BYTES,
  photoPathPrefix,
  profilePhotoPath,
} from '../shared/api'
import { Profile } from '../shared/domain'
import { requireArtist } from './auth'
import { Env } from './env'
import { PHOTO_KEY_PREFIX } from './store'
import * as Studio from './studio'

const encodeProfile = Schema.encodeSync(Profile)

const jsonError = (status: number, message: string) =>
  HttpServerResponse.jsonUnsafe({ error: message }, { status })

const uploadPhoto = Effect.gen(function* () {
  yield* requireArtist
  const request = yield* HttpServerRequest.HttpServerRequest
  const declaredLength = Number(request.headers['content-length'] ?? '0')
  if (declaredLength > MAX_PHOTO_BYTES) {
    return jsonError(413, Studio.photoTooLarge.message)
  }
  const profile = yield* Studio.setPhoto(
    new Uint8Array(yield* request.arrayBuffer),
  )
  return yield* HttpServerResponse.json(encodeProfile(profile))
}).pipe(
  Effect.catchTags({
    NotSignedIn: () => Effect.succeed(jsonError(401, 'Sign in first.')),
    NotAllowed: () => Effect.succeed(jsonError(403, 'Artists only.')),
    UploadRejected: ({ status, message }) =>
      Effect.succeed(jsonError(status, message)),
  }),
  Effect.catch(() => Effect.succeed(jsonError(500, 'Upload failed.'))),
)

const PHOTO_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/

const servePhoto = Effect.gen(function* () {
  const env = yield* Env
  const { photoId } = yield* HttpRouter.schemaPathParams(
    Schema.Struct({ photoId: Schema.String }),
  )
  if (!PHOTO_ID_PATTERN.test(photoId)) {
    return jsonError(404, 'Photo not found.')
  }
  const object = yield* Effect.promise(() =>
    env.AUDIO.get(`${PHOTO_KEY_PREFIX}${photoId}`),
  )
  if (object === null) {
    return jsonError(404, 'Photo not found.')
  }
  const headers = new Headers({
    'content-type': object.httpMetadata?.contentType ?? 'image/jpeg',
    'content-length': `${object.size}`,
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
    etag: object.httpEtag,
  })
  return HttpServerResponse.raw(new Response(object.body, { headers }))
}).pipe(
  Effect.catchTag('SchemaError', () =>
    Effect.succeed(jsonError(404, 'Photo not found.')),
  ),
)

export const photoRoute = `${photoPathPrefix}:photoId`

export const PhotoRoutes = Layer.mergeAll(
  HttpRouter.add('PUT', profilePhotoPath, uploadPhoto),
  HttpRouter.add('GET', photoRoute, servePhoto),
)

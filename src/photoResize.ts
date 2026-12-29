// Shrinks a band photo in the browser before upload, where CPU is free: at
// most MAX_EDGE pixels on its long side, re-encoded as WebP (or JPEG where the
// browser cannot write WebP, as in Safari). A phone photo of several MB comes
// out at a few hundred KB, which the public page loads quickly.

import { Data, Effect } from 'effect'

const MAX_EDGE = 1600
const QUALITY = 0.85

export class PhotoUnreadable extends Data.TaggedError('PhotoUnreadable')<{
  readonly message: string
}> {}

const unreadable = new PhotoUnreadable({
  message: 'That file isn’t a photo this browser can open. Try a JPEG or PNG.',
})

interface Drawable {
  readonly source: CanvasImageSource
  readonly width: number
  readonly height: number
  readonly release: () => void
}

const viaBitmap = (file: Blob) =>
  Effect.tryPromise({
    try: () => createImageBitmap(file, { imageOrientation: 'from-image' }),
    catch: () => unreadable,
  }).pipe(
    Effect.map((bitmap): Drawable => ({
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => bitmap.close(),
    })),
  )

// NOTE: Some formats (HEIC in Safari) decode as an <img> but not as an
// ImageBitmap.
const viaImageElement = (file: Blob) =>
  Effect.callback<Drawable, PhotoUnreadable>(resume => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.decoding = 'async'
    image.addEventListener('load', () =>
      resume(
        Effect.succeed({
          source: image,
          width: image.naturalWidth,
          height: image.naturalHeight,
          release: () => URL.revokeObjectURL(url),
        }),
      ),
    )
    image.addEventListener('error', () => {
      URL.revokeObjectURL(url)
      resume(Effect.fail(unreadable))
    })
    image.src = url
  })

const encode = (canvas: HTMLCanvasElement, type: string) =>
  Effect.callback<Blob | null>(resume => {
    canvas.toBlob(blob => resume(Effect.succeed(blob)), type, QUALITY)
  })

export const resizePhoto = (file: Blob) =>
  Effect.gen(function* () {
    const drawable = yield* viaBitmap(file).pipe(
      Effect.catch(() => viaImageElement(file)),
    )
    const scale = Math.min(
      1,
      MAX_EDGE / Math.max(drawable.width, drawable.height, 1),
    )
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(drawable.width * scale))
    canvas.height = Math.max(1, Math.round(drawable.height * scale))
    const context = canvas.getContext('2d')
    if (context === null) {
      drawable.release()
      return yield* unreadable
    }
    context.imageSmoothingQuality = 'high'
    context.drawImage(drawable.source, 0, 0, canvas.width, canvas.height)
    drawable.release()
    const webp = yield* encode(canvas, 'image/webp')
    if (webp !== null && webp.type === 'image/webp') {
      return webp
    }
    const jpeg = yield* encode(canvas, 'image/jpeg')
    return jpeg === null ? yield* unreadable : jpeg
  })

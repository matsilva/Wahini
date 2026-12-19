// Hand out a link to the public page or one of its songs: the system share
// sheet on phones and tablets, the clipboard everywhere else (desktop browsers
// that support navigator.share would open a share sheet nobody expects there).

import { Data, Effect, Predicate, Schema } from 'effect'
import { defineTaggedUnion } from 'foldkit/schema'

import { homeRouter, listenRouter } from './route'
import { type SongId } from './shared/domain'

export const ShareLinkOutcome = Schema.Literals([
  'Shared',
  'Copied',
  'Cancelled',
])
export type ShareLinkOutcome = typeof ShareLinkOutcome.Type

// Where a share button stands, for the Models that show one.
export const LinkShare = defineTaggedUnion({
  Idle: {},
  Sharing: {},
  Copied: {},
  Failed: { reason: Schema.String },
})
export type LinkShare = typeof LinkShare.Type

// NOTE: Once the share sheet is done, sent or closed, the button goes back to
// rest; only a copied link needs saying, since nothing on screen changed.
export const linkShareAfter = (outcome: ShareLinkOutcome): LinkShare =>
  outcome === 'Copied' ? LinkShare.Copied() : LinkShare.Idle()

export class ShareLinkFailed extends Data.TaggedError('ShareLinkFailed')<{
  readonly message: string
}> {}

class ShareCancelled extends Data.TaggedError('ShareCancelled') {}

const absoluteUrl = (path: string): string =>
  new URL(path, window.location.origin).href

const prefersShareSheet = (data: ShareData): boolean =>
  window.matchMedia('(pointer: coarse)').matches &&
  Predicate.isFunction(navigator.share) &&
  (!Predicate.isFunction(navigator.canShare) || navigator.canShare(data))

const copyLink = (
  url: string,
): Effect.Effect<ShareLinkOutcome, ShareLinkFailed> =>
  Effect.tryPromise({
    try: () => navigator.clipboard.writeText(url),
    catch: () =>
      new ShareLinkFailed({
        message: `Couldn’t copy the link. Here it is: ${url}`,
      }),
  }).pipe(Effect.as<ShareLinkOutcome>('Copied'))

const openShareSheet = (
  data: ShareData,
  url: string,
): Effect.Effect<ShareLinkOutcome, ShareLinkFailed> =>
  Effect.tryPromise({
    try: () => navigator.share(data),
    catch: error =>
      error instanceof DOMException && error.name === 'AbortError'
        ? new ShareCancelled()
        : new ShareLinkFailed({ message: 'Sharing didn’t work here.' }),
  }).pipe(
    Effect.as<ShareLinkOutcome>('Shared'),
    Effect.catchTag('ShareCancelled', () =>
      Effect.succeed<ShareLinkOutcome>('Cancelled'),
    ),
    Effect.catchTag('ShareLinkFailed', () => copyLink(url)),
  )

const shareLink = (
  path: string,
  title: string,
): Effect.Effect<ShareLinkOutcome, ShareLinkFailed> =>
  Effect.suspend(() => {
    const url = absoluteUrl(path)
    const data: ShareData = { title, url }
    return prefersShareSheet(data) ? openShareSheet(data, url) : copyLink(url)
  })

export const sharePublicPageLink = (
  title: string,
): Effect.Effect<ShareLinkOutcome, ShareLinkFailed> =>
  shareLink(homeRouter(), title)

export const shareSongLink = (
  songId: SongId,
  title: string,
): Effect.Effect<ShareLinkOutcome, ShareLinkFailed> =>
  shareLink(listenRouter({ songId }), title)

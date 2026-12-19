// Hand out the link to the public page: the system share sheet on phones and
// tablets, the clipboard everywhere else (desktop browsers that support
// navigator.share would open a share sheet nobody expects there).

import { Data, Effect, Predicate, Schema } from 'effect'

import { homeRouter } from './route'

export const PublicLinkOutcome = Schema.Literals([
  'Shared',
  'Copied',
  'Cancelled',
])
export type PublicLinkOutcome = typeof PublicLinkOutcome.Type

export class PublicLinkFailed extends Data.TaggedError('PublicLinkFailed')<{
  readonly message: string
}> {}

class ShareCancelled extends Data.TaggedError('ShareCancelled') {}

const publicPageUrl = (): string =>
  new URL(homeRouter(), window.location.origin).href

const prefersShareSheet = (data: ShareData): boolean =>
  window.matchMedia('(pointer: coarse)').matches &&
  Predicate.isFunction(navigator.share) &&
  (!Predicate.isFunction(navigator.canShare) || navigator.canShare(data))

const copyLink = (
  url: string,
): Effect.Effect<PublicLinkOutcome, PublicLinkFailed> =>
  Effect.tryPromise({
    try: () => navigator.clipboard.writeText(url),
    catch: () =>
      new PublicLinkFailed({
        message: `Couldn’t copy the link. Your public page is ${url}`,
      }),
  }).pipe(Effect.as<PublicLinkOutcome>('Copied'))

const shareLink = (
  data: ShareData,
  url: string,
): Effect.Effect<PublicLinkOutcome, PublicLinkFailed> =>
  Effect.tryPromise({
    try: () => navigator.share(data),
    catch: error =>
      error instanceof DOMException && error.name === 'AbortError'
        ? new ShareCancelled()
        : new PublicLinkFailed({ message: 'Sharing didn’t work here.' }),
  }).pipe(
    Effect.as<PublicLinkOutcome>('Shared'),
    Effect.catchTag('ShareCancelled', () =>
      Effect.succeed<PublicLinkOutcome>('Cancelled'),
    ),
    Effect.catchTag('PublicLinkFailed', () => copyLink(url)),
  )

export const sharePublicPageLink = (
  title: string,
): Effect.Effect<PublicLinkOutcome, PublicLinkFailed> =>
  Effect.suspend(() => {
    const url = publicPageUrl()
    const data: ShareData = { title, url }
    return prefersShareSheet(data) ? shareLink(data, url) : copyLink(url)
  })

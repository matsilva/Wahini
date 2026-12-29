// The public pages a shared link opens, served as the app's own page with
// link preview tags, so a link pasted into a message, a post or a search
// result shows the artist rather than the app:
// - `/`, the public page: the artist's name, tagline (or bio) and photo.
// - `/listen/<songId>`, the page opened on one song: the song and the artist
//   when the song is public. Private and unknown songs get the plain page,
//   which names nothing.
// Links name the artist's own domain when SITE_DOMAIN is set.

import { Effect, Option, Schema, String } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { songPagePath, songPagePrefix } from '../shared/api'
import {
  type Catalog,
  PublicTrack,
  SongId,
  findPublicTrack,
} from '../shared/domain'
import { canonicalOrigin, siteDomainHostname } from '../shared/siteDomain'
import { Env } from './env'
import * as Studio from './studio'

export interface PagePreview {
  readonly title: string
  readonly description: string
  readonly url: string
  readonly type: 'website' | 'music.song'
  readonly maybeImage: Option.Option<string>
  readonly siteName: string
}

const DESCRIPTION_LENGTH = 200

const shortened = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= DESCRIPTION_LENGTH
    ? flat
    : `${flat.slice(0, DESCRIPTION_LENGTH - 1).replace(/\s+\S*$/, '')}…`
}

const photoUrl = (catalog: Catalog, origin: string): Option.Option<string> =>
  Option.map(catalog.profile.maybePhotoUrl, path => `${origin}${path}`)

export const homePreview = (catalog: Catalog, origin: string): PagePreview => {
  const { name, tagline, bio } = catalog.profile
  return {
    title: name,
    description: String.isNonEmpty(tagline)
      ? shortened(tagline)
      : String.isNonEmpty(bio)
        ? shortened(bio)
        : `Listen to ${name}.`,
    url: `${origin}/`,
    type: 'website',
    maybeImage: photoUrl(catalog, origin),
    siteName: name,
  }
}

export const songPreview = (
  catalog: Catalog,
  songId: SongId,
  origin: string,
): Option.Option<PagePreview> =>
  Option.map(findPublicTrack(catalog, songId), track => {
    const artist = catalog.profile.name
    const byArtist = String.isEmpty(artist) ? '' : ` by ${artist}`
    return {
      title: String.isEmpty(artist)
        ? track.title
        : `${track.title} · ${artist}`,
      description: PublicTrack.match(track, {
        Playable: ({ title }) => `Listen to “${title}”${byArtist}.`,
        ComingSoon: ({ title }) => `“${title}”${byArtist} is coming soon.`,
      }),
      url: `${origin}${songPagePath(songId)}`,
      type: 'music.song',
      maybeImage: photoUrl(catalog, origin),
      siteName: artist,
    }
  })

const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

// NOTE: Without a photo the app icon stands in, as a small square card; a
// photo gets the large card.
const previewTags = (preview: PagePreview, origin: string): string => {
  const property = (name: string, content: string) =>
    `<meta property="${name}" content="${escapeHtml(content)}" />`
  const named = (name: string, content: string) =>
    `<meta name="${name}" content="${escapeHtml(content)}" />`
  const image = Option.getOrElse(
    preview.maybeImage,
    () => `${origin}/icons/icon-512.png`,
  )
  return [
    `<title>${escapeHtml(preview.title)}</title>`,
    named('description', preview.description),
    property('og:type', preview.type),
    property('og:title', preview.title),
    property('og:description', preview.description),
    property('og:url', preview.url),
    property('og:image', image),
    ...(String.isEmpty(preview.siteName)
      ? []
      : [property('og:site_name', preview.siteName)]),
    named(
      'twitter:card',
      Option.isSome(preview.maybeImage) ? 'summary_large_image' : 'summary',
    ),
    named('twitter:title', preview.title),
    named('twitter:description', preview.description),
    named('twitter:image', image),
    `<link rel="canonical" href="${escapeHtml(preview.url)}" />`,
  ].join('\n    ')
}

// NOTE: The page's tags replace the app's own title and description, so a
// preview never mixes the app's generic description with the artist's.
export const withPreview = (
  html: string,
  preview: PagePreview,
  origin: string,
): string =>
  html
    .replace(/\s*<title>[^<]*<\/title>/, '')
    .replace(/\s*<meta\s+name="description"[^>]*>/, '')
    .replace('</head>', `  ${previewTags(preview, origin)}\n  </head>`)

const requestOrigin = Effect.map(HttpServerRequest.HttpServerRequest, request =>
  Option.match(HttpServerRequest.toURL(request), {
    onNone: () => '',
    onSome: url => url.origin,
  }),
)

const appShell = (origin: string) =>
  Effect.gen(function* () {
    const env = yield* Env
    return yield* Effect.promise(() =>
      env.ASSETS.fetch(new Request(new URL('/', origin))).then(response =>
        response.text(),
      ),
    )
  })

// Serves the app's page with the preview `toPreview` makes of the public
// catalog. Without a preview the link still opens the page, so a catalog
// that cannot be read leaves the page plain rather than failing it.
const servePage = (
  toPreview: (catalog: Catalog, origin: string) => Option.Option<PagePreview>,
) =>
  Effect.gen(function* () {
    const env = yield* Env
    const origin = yield* requestOrigin
    const linkOrigin = canonicalOrigin(
      origin,
      siteDomainHostname(env.SITE_DOMAIN),
    )
    const shell = yield* appShell(origin)
    const maybePreview = yield* Studio.catalog.pipe(
      Effect.map(catalog => toPreview(catalog, linkOrigin)),
      Effect.catchCause(() => Effect.succeed(Option.none<PagePreview>())),
    )
    return HttpServerResponse.text(
      Option.match(maybePreview, {
        onNone: () => shell,
        onSome: preview => withPreview(shell, preview, linkOrigin),
      }),
      {
        contentType: 'text/html; charset=utf-8',
        headers: { 'cache-control': 'no-cache' },
      },
    )
  })

const serveSongPage = Effect.gen(function* () {
  const { songId } = yield* HttpRouter.schemaPathParams(
    Schema.Struct({ songId: SongId }),
  )
  return yield* servePage((catalog, origin) =>
    songPreview(catalog, songId, origin),
  )
})

const serveHomePage = servePage((catalog, origin) =>
  Option.some(homePreview(catalog, origin)),
)

export const songPageRoute = `${songPagePrefix}:songId`

export const SongPageRoutes = HttpRouter.add(
  'GET',
  songPageRoute,
  serveSongPage,
)

export const HomePageRoutes = HttpRouter.add('GET', '/', serveHomePage)

// The page a song link (/listen/<songId>) opens: the app's own page, with link
// preview tags naming the song when it is public, so a link pasted into a
// message or a post shows the song and the artist. Private and unknown songs
// get the plain page, which names nothing.

import { Effect, Option, Schema, String } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { songPagePath, songPagePrefix } from '../shared/api'
import {
  type Catalog,
  PublicTrack,
  SongId,
  findPublicTrack,
} from '../shared/domain'
import { Env } from './env'
import * as Studio from './studio'

export interface SongPreview {
  readonly title: string
  readonly description: string
  readonly url: string
  readonly imageUrl: string
  readonly siteName: string
}

export const songPreview = (
  catalog: Catalog,
  songId: SongId,
  origin: string,
): Option.Option<SongPreview> =>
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
      imageUrl: `${origin}/icons/icon-512.png`,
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

const previewTags = (preview: SongPreview): string => {
  const property = (name: string, content: string) =>
    `<meta property="${name}" content="${escapeHtml(content)}" />`
  const named = (name: string, content: string) =>
    `<meta name="${name}" content="${escapeHtml(content)}" />`
  return [
    `<title>${escapeHtml(preview.title)}</title>`,
    named('description', preview.description),
    property('og:type', 'music.song'),
    property('og:title', preview.title),
    property('og:description', preview.description),
    property('og:url', preview.url),
    property('og:image', preview.imageUrl),
    ...(String.isEmpty(preview.siteName)
      ? []
      : [property('og:site_name', preview.siteName)]),
    named('twitter:card', 'summary'),
    named('twitter:title', preview.title),
    named('twitter:description', preview.description),
    `<link rel="canonical" href="${escapeHtml(preview.url)}" />`,
  ].join('\n    ')
}

// NOTE: The song's tags replace the page's own title and description, so a
// preview never mixes the app's generic description with the song's.
export const withSongPreview = (html: string, preview: SongPreview): string =>
  html
    .replace(/\s*<title>[^<]*<\/title>/, '')
    .replace(/\s*<meta\s+name="description"[^>]*>/, '')
    .replace('</head>', `  ${previewTags(preview)}\n  </head>`)

const appShell = (origin: string) =>
  Effect.gen(function* () {
    const env = yield* Env
    return yield* Effect.promise(() =>
      env.ASSETS.fetch(new Request(new URL('/', origin))).then(response =>
        response.text(),
      ),
    )
  })

const servePage = Effect.gen(function* () {
  const { songId } = yield* HttpRouter.schemaPathParams(
    Schema.Struct({ songId: SongId }),
  )
  const request = yield* HttpServerRequest.HttpServerRequest
  const origin = Option.match(HttpServerRequest.toURL(request), {
    onNone: () => '',
    onSome: url => url.origin,
  })
  const shell = yield* appShell(origin)
  // NOTE: Without its preview the link still opens the song, so a catalog
  // that cannot be read leaves the page plain rather than failing it.
  const maybePreview = yield* Studio.catalog.pipe(
    Effect.map(catalog => songPreview(catalog, songId, origin)),
    Effect.catchCause(() => Effect.succeed(Option.none<SongPreview>())),
  )
  return HttpServerResponse.text(
    Option.match(maybePreview, {
      onNone: () => shell,
      onSome: preview => withSongPreview(shell, preview),
    }),
    {
      contentType: 'text/html; charset=utf-8',
      headers: { 'cache-control': 'no-cache' },
    },
  )
})

export const songPageRoute = `${songPagePrefix}:songId`

export const SongPageRoutes = HttpRouter.add('GET', songPageRoute, servePage)

import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import {
  AlbumId,
  type Catalog,
  PublicTrack,
  SongId,
  TakeId,
} from '../shared/domain'
import { songPreview, withSongPreview } from './songPage'

const released = SongId.make('song-released')
const teaser = SongId.make('song-teaser')

const catalog: Catalog = {
  profile: { name: 'Ada & The "Wrens"', tagline: '' },
  albums: [
    {
      album: { id: AlbumId.make('album-1'), title: 'Lights', createdAt: 0 },
      tracks: [
        PublicTrack.Playable({
          songId: released,
          takeId: TakeId.make('take-1'),
          title: 'Night <Drive>',
          maybeDurationMs: Option.none(),
        }),
      ],
    },
  ],
  singles: [PublicTrack.ComingSoon({ songId: teaser, title: 'Ghosts' })],
}

const origin = 'https://wrens.example'

const shell = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta
      name="description"
      content="Capture song ideas in the field."
    />
    <title>Audetic Takes</title>
  </head>
  <body><div id="root"></div></body>
</html>`

describe('song link previews', () => {
  it('describe a released song as playable, by the artist', () => {
    expect(songPreview(catalog, released, origin)).toEqual(
      Option.some({
        title: 'Night <Drive> · Ada & The "Wrens"',
        description: 'Listen to “Night <Drive>” by Ada & The "Wrens".',
        url: 'https://wrens.example/listen/song-released',
        imageUrl: 'https://wrens.example/icons/icon-512.png',
        siteName: 'Ada & The "Wrens"',
      }),
    )
  })

  it('describe a teaser as coming soon', () => {
    expect(
      Option.map(
        songPreview(catalog, teaser, origin),
        ({ description }) => description,
      ),
    ).toEqual(Option.some('“Ghosts” by Ada & The "Wrens" is coming soon.'))
  })

  it('name nothing for a song the public cannot see', () => {
    expect(songPreview(catalog, SongId.make('song-private'), origin)).toEqual(
      Option.none(),
    )
  })

  it('replace the page title and description with escaped song tags', () => {
    const html = Option.match(songPreview(catalog, released, origin), {
      onNone: () => shell,
      onSome: preview => withSongPreview(shell, preview),
    })
    expect(html).not.toContain('<title>Audetic Takes</title>')
    expect(html).not.toContain('Capture song ideas')
    expect(html).toContain(
      '<title>Night &lt;Drive&gt; · Ada &amp; The &quot;Wrens&quot;</title>',
    )
    expect(html).toContain(
      '<meta property="og:url" content="https://wrens.example/listen/song-released" />',
    )
    expect(html).toContain('<meta property="og:type" content="music.song" />')
    expect(html).toContain('<meta name="twitter:card" content="summary" />')
    expect(html.indexOf('og:title')).toBeLessThan(html.indexOf('</head>'))
    expect(html).toContain('<div id="root"></div>')
  })
})

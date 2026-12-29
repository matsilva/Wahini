import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import {
  AlbumId,
  type Catalog,
  PublicTrack,
  SongId,
  TakeId,
} from '../shared/domain'
import { homePreview, songPreview, withPreview } from './songPage'

const released = SongId.make('song-released')
const teaser = SongId.make('song-teaser')

const catalog: Catalog = {
  profile: {
    name: 'Ada & The "Wrens"',
    tagline: '',
    bio: '',
    links: [],
    maybePhotoUrl: Option.none(),
  },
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
        type: 'music.song',
        maybeImage: Option.none(),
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
      onSome: preview => withPreview(shell, preview, origin),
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

const withPhoto: Catalog = {
  ...catalog,
  profile: {
    ...catalog.profile,
    tagline: 'Desert rock from the coast',
    bio: 'A four-piece.',
    maybePhotoUrl: Option.some('/api/photos/abc-123'),
  },
}

describe('home page previews', () => {
  it('name the artist, with the tagline and the photo', () => {
    expect(homePreview(withPhoto, origin)).toEqual({
      title: 'Ada & The "Wrens"',
      description: 'Desert rock from the coast',
      url: 'https://wrens.example/',
      type: 'website',
      maybeImage: Option.some('https://wrens.example/api/photos/abc-123'),
      siteName: 'Ada & The "Wrens"',
    })
  })

  it('fall back to the bio, then to a plain invitation', () => {
    const noTagline: Catalog = {
      ...withPhoto,
      profile: { ...withPhoto.profile, tagline: '' },
    }
    expect(homePreview(noTagline, origin).description).toBe('A four-piece.')
    expect(homePreview(catalog, origin).description).toBe(
      'Listen to Ada & The "Wrens".',
    )
  })

  it('shorten a long bio at a word', () => {
    const longBio: Catalog = {
      ...catalog,
      profile: { ...catalog.profile, bio: 'word '.repeat(80) },
    }
    const { description } = homePreview(longBio, origin)
    expect(description.length).toBeLessThanOrEqual(200)
    expect(description.endsWith('word…')).toBe(true)
  })

  it('use the photo as a large card, or the app icon as a small one', () => {
    const photoPage = withPreview(shell, homePreview(withPhoto, origin), origin)
    expect(photoPage).toContain(
      '<meta property="og:image" content="https://wrens.example/api/photos/abc-123" />',
    )
    expect(photoPage).toContain(
      '<meta name="twitter:card" content="summary_large_image" />',
    )
    expect(photoPage).toContain('<meta property="og:type" content="website" />')
    expect(photoPage).toContain(
      '<link rel="canonical" href="https://wrens.example/" />',
    )
    const plainPage = withPreview(shell, homePreview(catalog, origin), origin)
    expect(plainPage).toContain(
      '<meta property="og:image" content="https://wrens.example/icons/icon-512.png" />',
    )
    expect(plainPage).toContain(
      '<meta name="twitter:card" content="summary" />',
    )
  })

  it('give song previews the band photo too', () => {
    expect(
      Option.map(
        songPreview(withPhoto, released, origin),
        ({ maybeImage }) => maybeImage,
      ),
    ).toEqual(
      Option.some(Option.some('https://wrens.example/api/photos/abc-123')),
    )
  })
})

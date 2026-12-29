import { Option, Result } from 'effect'
import { describe, expect, it } from 'vitest'

import {
  MAX_LINKS,
  cleanLinks,
  linkDisplayName,
  linkPlatform,
  normalizeLinkUrl,
} from './links'

describe('linkPlatform', () => {
  it('reads the platform from the hostname', () => {
    expect(linkPlatform('https://www.instagram.com/wahini')).toBe('Instagram')
    expect(linkPlatform('https://instagr.am/p/x')).toBe('Instagram')
    expect(linkPlatform('https://www.tiktok.com/@wahini')).toBe('TikTok')
    expect(linkPlatform('https://youtu.be/abc')).toBe('YouTube')
    expect(linkPlatform('https://music.youtube.com/channel/x')).toBe('YouTube')
    expect(linkPlatform('https://open.spotify.com/artist/1')).toBe('Spotify')
    expect(linkPlatform('https://music.apple.com/us/artist/1')).toBe(
      'AppleMusic',
    )
    expect(linkPlatform('https://wahini.bandcamp.com/')).toBe('Bandcamp')
    expect(linkPlatform('https://soundcloud.com/wahini')).toBe('SoundCloud')
    expect(linkPlatform('https://m.facebook.com/wahini')).toBe('Facebook')
    expect(linkPlatform('mailto:booking@example.com')).toBe('Email')
  })

  it('treats anything else as a website', () => {
    expect(linkPlatform('https://example.com')).toBe('Website')
    expect(linkPlatform('https://notinstagram.com')).toBe('Website')
    expect(linkPlatform('https://apple.com')).toBe('Website')
    expect(linkPlatform('not a url')).toBe('Website')
  })
})

describe('normalizeLinkUrl', () => {
  it('adds https:// and turns email addresses into mailto links', () => {
    expect(normalizeLinkUrl(' instagram.com/wahini ')).toEqual(
      Option.some('https://instagram.com/wahini'),
    )
    expect(normalizeLinkUrl('booking@wahini.example')).toEqual(
      Option.some('mailto:booking@wahini.example'),
    )
    expect(normalizeLinkUrl('mailto:booking@wahini.example')).toEqual(
      Option.some('mailto:booking@wahini.example'),
    )
    expect(normalizeLinkUrl('http://example.com/a?b=1')).toEqual(
      Option.some('http://example.com/a?b=1'),
    )
  })

  it('refuses what a browser should not open from a link', () => {
    expect(normalizeLinkUrl('')).toEqual(Option.none())
    expect(normalizeLinkUrl('javascript:alert(1)')).toEqual(Option.none())
    expect(normalizeLinkUrl('data:text/html,hi')).toEqual(Option.none())
    expect(normalizeLinkUrl('localhost')).toEqual(Option.none())
    expect(normalizeLinkUrl('mailto:nobody')).toEqual(Option.none())
  })
})

describe('linkDisplayName', () => {
  it('prefers the label, then the platform, hostname or address', () => {
    expect(
      linkDisplayName({ label: 'Tickets', url: 'https://example.com' }),
    ).toBe('Tickets')
    expect(
      linkDisplayName({ label: ' ', url: 'https://open.spotify.com/x' }),
    ).toBe('Spotify')
    expect(
      linkDisplayName({ label: '', url: 'https://www.example.com/x' }),
    ).toBe('example.com')
    expect(
      linkDisplayName({ label: '', url: 'mailto:booking@example.com' }),
    ).toBe('booking@example.com')
  })
})

describe('cleanLinks', () => {
  it('trims, normalizes and drops empty rows', () => {
    expect(
      cleanLinks([
        { label: ' Insta ', url: 'instagram.com/wahini' },
        { label: '', url: '' },
        { label: '', url: 'book@wahini.example' },
      ]),
    ).toEqual(
      Result.succeed([
        { label: 'Insta', url: 'https://instagram.com/wahini' },
        { label: '', url: 'mailto:book@wahini.example' },
      ]),
    )
  })

  it('keeps the first of links to the same address', () => {
    expect(
      cleanLinks([
        { label: 'IG', url: 'instagram.com/wahini' },
        { label: 'Again', url: 'https://instagram.com/wahini' },
      ]),
    ).toEqual(
      Result.succeed([{ label: 'IG', url: 'https://instagram.com/wahini' }]),
    )
  })

  it('names the first link that is wrong', () => {
    expect(
      cleanLinks([
        { label: '', url: 'https://example.com' },
        { label: 'Shop', url: 'javascript:void(0)' },
      ]),
    ).toEqual(
      Result.fail(
        'Link 2 (“javascript:void(0)”) isn’t a web or email address.',
      ),
    )
    expect(cleanLinks([{ label: 'Shop', url: '' }])).toEqual(
      Result.fail('Link 1 (“Shop”) needs a web or email address.'),
    )
    expect(
      cleanLinks([{ label: 'x'.repeat(41), url: 'https://example.com' }]),
    ).toEqual(Result.fail('Link 1’s label is longer than 40 characters.'))
  })

  it('caps the number of links', () => {
    const many = Array.from({ length: MAX_LINKS + 1 }, (_, index) => ({
      label: '',
      url: `https://example.com/${index}`,
    }))
    expect(Result.isFailure(cleanLinks(many))).toBe(true)
  })
})

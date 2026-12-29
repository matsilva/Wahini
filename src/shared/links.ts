// The artist's links to the rest of the web: socials, streaming, a shop,
// booking by email. Only a label and a URL are stored; the platform (and so
// the icon) is read from the URL's hostname whenever it is shown, so a new
// platform needs no migration.

import { Array, Option, Result, String } from 'effect'

import { type ProfileLink } from './domain'

export const MAX_LINKS = 12
export const MAX_LINK_LABEL_LENGTH = 40
export const MAX_LINK_URL_LENGTH = 500

export type LinkPlatform =
  | 'Instagram'
  | 'TikTok'
  | 'YouTube'
  | 'Spotify'
  | 'AppleMusic'
  | 'Bandcamp'
  | 'SoundCloud'
  | 'Facebook'
  | 'Email'
  | 'Website'

const platformName: Record<LinkPlatform, string> = {
  Instagram: 'Instagram',
  TikTok: 'TikTok',
  YouTube: 'YouTube',
  Spotify: 'Spotify',
  AppleMusic: 'Apple Music',
  Bandcamp: 'Bandcamp',
  SoundCloud: 'SoundCloud',
  Facebook: 'Facebook',
  Email: 'Email',
  Website: 'Website',
}

export const linkPlatformName = (platform: LinkPlatform): string =>
  platformName[platform]

// Hostnames (and their subdomains) of each platform. The first match wins.
const PLATFORM_HOSTS: ReadonlyArray<
  readonly [LinkPlatform, ReadonlyArray<string>]
> = [
  ['Instagram', ['instagram.com', 'instagr.am']],
  ['TikTok', ['tiktok.com']],
  ['YouTube', ['youtube.com', 'youtu.be']],
  ['Spotify', ['spotify.com', 'spotify.link']],
  ['AppleMusic', ['music.apple.com', 'itunes.apple.com']],
  ['Bandcamp', ['bandcamp.com']],
  ['SoundCloud', ['soundcloud.com', 'snd.sc']],
  ['Facebook', ['facebook.com', 'fb.com', 'fb.me']],
]

const isHostOf = (hostname: string, host: string): boolean =>
  hostname === host || hostname.endsWith(`.${host}`)

const parseUrl = (url: string): Option.Option<URL> => {
  try {
    return Option.some(new URL(url))
  } catch {
    return Option.none()
  }
}

export const linkPlatform = (url: string): LinkPlatform =>
  Option.match(parseUrl(url), {
    onNone: () => 'Website',
    onSome: parsed => {
      if (parsed.protocol === 'mailto:') {
        return 'Email'
      }
      const hostname = parsed.hostname.toLowerCase()
      return Option.match(
        Array.findFirst(PLATFORM_HOSTS, ([, hosts]) =>
          Array.some(hosts, host => isHostOf(hostname, host)),
        ),
        { onNone: () => 'Website', onSome: ([platform]) => platform },
      )
    },
  })

const EMAIL_PATTERN = /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/

// What the artist typed, as a URL a browser can open: `name@example.com`
// becomes a mailto: link and `example.com/band` gets https://. None when it
// cannot be one.
export const normalizeLinkUrl = (input: string): Option.Option<string> => {
  const trimmed = String.trim(input)
  if (String.isEmpty(trimmed)) {
    return Option.none()
  }
  if (EMAIL_PATTERN.test(trimmed)) {
    return Option.some(`mailto:${trimmed}`)
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
    ? trimmed
    : `https://${trimmed.replace(/^\/+/, '')}`
  return Option.flatMap(parseUrl(withScheme), parsed => {
    if (parsed.protocol === 'mailto:') {
      return EMAIL_PATTERN.test(decodeURIComponent(parsed.pathname))
        ? Option.some(parsed.href)
        : Option.none()
    }
    const isWeb = parsed.protocol === 'https:' || parsed.protocol === 'http:'
    return isWeb && parsed.hostname.includes('.')
      ? Option.some(parsed.href)
      : Option.none()
  })
}

// The name a link goes by: its label, or else its platform's name. A plain
// website with no label goes by its hostname, and an email link by its
// address.
export const linkDisplayName = (link: ProfileLink): string => {
  const label = String.trim(link.label)
  if (String.isNonEmpty(label)) {
    return label
  }
  const platform = linkPlatform(link.url)
  return Option.match(parseUrl(link.url), {
    onNone: () => linkPlatformName(platform),
    onSome: parsed =>
      platform === 'Email'
        ? decodeURIComponent(parsed.pathname)
        : platform === 'Website'
          ? parsed.hostname.replace(/^www\./, '')
          : linkPlatformName(platform),
  })
}

// Cleans up a list of links for saving: trims labels, normalizes URLs and
// drops rows left completely empty, and repeats of a URL already listed. Fails with a message naming the first
// problem, written for the artist.
export const cleanLinks = (
  links: ReadonlyArray<ProfileLink>,
): Result.Result<ReadonlyArray<ProfileLink>, string> => {
  const filled = Array.filter(
    links,
    link =>
      String.isNonEmpty(String.trim(link.label)) ||
      String.isNonEmpty(String.trim(link.url)),
  )
  if (filled.length > MAX_LINKS) {
    return Result.fail(`Up to ${MAX_LINKS} links.`)
  }
  const cleaned = Result.all(
    Array.map(filled, (link, index): Result.Result<ProfileLink, string> => {
      const label = String.trim(link.label)
      if (label.length > MAX_LINK_LABEL_LENGTH) {
        return Result.fail(
          `Link ${index + 1}’s label is longer than ${MAX_LINK_LABEL_LENGTH} characters.`,
        )
      }
      return Option.match(
        Option.filter(
          normalizeLinkUrl(link.url),
          url => url.length <= MAX_LINK_URL_LENGTH,
        ),
        {
          onNone: () =>
            Result.fail(
              String.isEmpty(String.trim(link.url))
                ? `Link ${index + 1} (“${label}”) needs a web or email address.`
                : `Link ${index + 1} (“${String.trim(link.url)}”) isn’t a web or email address.`,
            ),
          onSome: url => Result.succeed({ label, url }),
        },
      )
    }),
  )
  return Result.map(cleaned, all =>
    Array.dedupeWith(all, (left, right) => left.url === right.url),
  )
}

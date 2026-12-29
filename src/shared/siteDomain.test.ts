import { describe, expect, it } from 'vitest'

import {
  canonicalOrigin,
  parseSiteDomain,
  siteDomainHostname,
  wwwRedirectTarget,
} from './siteDomain'

describe('parseSiteDomain', () => {
  it('is none when unset or blank', () => {
    expect(parseSiteDomain(undefined)).toEqual({ _tag: 'None' })
    expect(parseSiteDomain('  ')).toEqual({ _tag: 'None' })
  })

  it('accepts the domain however it is written', () => {
    for (const input of [
      'wahini.example',
      'WAHINI.example',
      'https://wahini.example/',
      'www.wahini.example',
      'https://www.wahini.example/listen?x=1',
      'wahini.example.',
    ]) {
      expect(parseSiteDomain(input)).toEqual({
        _tag: 'Domain',
        hostname: 'wahini.example',
      })
    }
    expect(siteDomainHostname('music.band.co.uk')).toBe('music.band.co.uk')
  })

  it('refuses what is not a hostname', () => {
    expect(parseSiteDomain('localhost')._tag).toBe('Invalid')
    expect(parseSiteDomain('my band.com')._tag).toBe('Invalid')
    expect(parseSiteDomain('band.com:8080')._tag).toBe('Invalid')
    expect(siteDomainHostname('-bad-.com')).toBeNull()
  })
})

describe('wwwRedirectTarget', () => {
  it('sends www to the same path on the bare domain', () => {
    expect(
      wwwRedirectTarget(
        new URL('https://www.wahini.example/listen/abc?ref=ig'),
        'wahini.example',
      ),
    ).toBe('https://wahini.example/listen/abc?ref=ig')
  })

  it('leaves every other address alone', () => {
    expect(
      wwwRedirectTarget(new URL('https://wahini.example/'), 'wahini.example'),
    ).toBeNull()
    expect(
      wwwRedirectTarget(
        new URL('https://takes.someone.workers.dev/'),
        'wahini.example',
      ),
    ).toBeNull()
    expect(
      wwwRedirectTarget(new URL('https://www.wahini.example/'), null),
    ).toBeNull()
  })
})

describe('canonicalOrigin', () => {
  it('names the artist domain when there is one', () => {
    expect(canonicalOrigin('https://x.workers.dev', 'wahini.example')).toBe(
      'https://wahini.example',
    )
    expect(canonicalOrigin('https://x.workers.dev', null)).toBe(
      'https://x.workers.dev',
    )
  })
})

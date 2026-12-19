import { describe, expect, it } from 'vitest'

import { attachmentDisposition, parseRange } from './audio'

const size = 1_000

describe('audio byte ranges', () => {
  it('sends the whole file without a readable single range', () => {
    expect(parseRange(undefined, size)).toEqual({ _tag: 'Whole' })
    expect(parseRange('bytes=-', size)).toEqual({ _tag: 'Whole' })
    expect(parseRange('bytes=0-1,5-9', size)).toEqual({ _tag: 'Whole' })
    expect(parseRange('items=0-1', size)).toEqual({ _tag: 'Whole' })
  })

  it('answers the probe and open-ended ranges browsers use to seek', () => {
    expect(parseRange('bytes=0-1', size)).toEqual({
      _tag: 'Partial',
      offset: 0,
      length: 2,
    })
    expect(parseRange('bytes=600-', size)).toEqual({
      _tag: 'Partial',
      offset: 600,
      length: 400,
    })
    expect(parseRange('bytes=900-5000', size)).toEqual({
      _tag: 'Partial',
      offset: 900,
      length: 100,
    })
    expect(parseRange('bytes=-100', size)).toEqual({
      _tag: 'Partial',
      offset: 900,
      length: 100,
    })
  })

  it('refuses a range that starts past the end', () => {
    expect(parseRange('bytes=1000-', size)).toEqual({ _tag: 'Unsatisfiable' })
    expect(parseRange('bytes=-0', size)).toEqual({ _tag: 'Unsatisfiable' })
    expect(parseRange('bytes=0-', 0)).toEqual({ _tag: 'Unsatisfiable' })
  })
})

describe('audio downloads', () => {
  it('names the file for old and new clients alike', () => {
    expect(attachmentDisposition('Ghosts - TK 03.wav')).toBe(
      `attachment; filename="Ghosts - TK 03.wav"; filename*=UTF-8''Ghosts%20-%20TK%2003.wav`,
    )
    expect(attachmentDisposition('Café (live) - TK 01.m4a')).toBe(
      `attachment; filename="Cafe (live) - TK 01.m4a"; filename*=UTF-8''Caf%C3%A9%20%28live%29%20-%20TK%2001.m4a`,
    )
    expect(attachmentDisposition('夜 - TK 01.m4a')).toBe(
      `attachment; filename="- TK 01.m4a"; filename*=UTF-8''%E5%A4%9C%20-%20TK%2001.m4a`,
    )
  })
})

import { describe, expect, it } from 'vitest'

import { parseRange } from './audio'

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

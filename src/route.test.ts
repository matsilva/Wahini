import { Option } from 'effect'
import { fromString } from 'foldkit/url'
import { describe, expect, it } from 'vitest'

import { AppRoute, listenRouter, urlToAppRoute } from './route'
import { songPagePath } from './shared/api'
import { SongId } from './shared/domain'

const songId = SongId.make('8f14e45f-ceea-467a-9575-6b2d1e3c9d01')

describe('song links', () => {
  it('match the path the Worker serves with link previews', () => {
    expect(listenRouter({ songId })).toBe(songPagePath(songId))
  })

  it('open the public page on that song', () => {
    expect(
      Option.map(
        fromString(`https://wrens.example${songPagePath(songId)}`),
        urlToAppRoute,
      ),
    ).toEqual(Option.some(AppRoute.Listen({ songId })))
  })
})

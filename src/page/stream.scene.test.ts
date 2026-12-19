import { Option } from 'effect'
import {
  Command,
  click,
  expect,
  expectOutMessage,
  given,
  role,
  scene,
  text,
  withViewInputs,
} from 'foldkit/scene'
import { describe, test } from 'vitest'

import {
  type Catalog,
  PublicTrack,
  SongId,
  TakeId,
  Viewer,
} from '../shared/domain'
import {
  Message,
  OutMessage,
  ShareSongLink,
  init,
  update,
  view,
} from './stream'

const nightDrive = SongId.make('song-night-drive')
const ghosts = SongId.make('song-ghosts')
const nightDriveTake = TakeId.make('take-1')

const catalog: Catalog = {
  profile: { name: 'The Wrens', tagline: '' },
  albums: [],
  singles: [
    PublicTrack.Playable({
      songId: SongId.make('song-intro'),
      takeId: TakeId.make('take-0'),
      title: 'Intro',
      maybeDurationMs: Option.none(),
    }),
    PublicTrack.Playable({
      songId: nightDrive,
      takeId: nightDriveTake,
      title: 'Night Drive',
      maybeDurationMs: Option.some(180_000),
    }),
    PublicTrack.ComingSoon({ songId: ghosts, title: 'Ghosts' }),
  ],
}

const loaded = (maybeLinkedSongId: Option.Option<SongId>) =>
  update(
    init(maybeLinkedSongId).model,
    Message.SucceededLoadCatalog({ catalog }),
  ).model

const streamView = withViewInputs(view, {
  viewer: Viewer.Visitor(),
  isPlayerActive: false,
})()

describe('public page song links', () => {
  test('a link to a song offers to play that song first', () => {
    scene(
      { update, view: streamView },
      given(loaded(Option.some(nightDrive))),
      expect(role('button', { name: '▶ Play Night Drive' })).toExist(),
      click(role('button', { name: '▶ Play Night Drive' })),
      expectOutMessage(
        OutMessage.RequestedPlayback({
          queue: [
            {
              takeId: TakeId.make('take-0'),
              title: 'Intro',
              detail: 'The Wrens · Single',
              maybeDurationMs: Option.none(),
            },
            {
              takeId: nightDriveTake,
              title: 'Night Drive',
              detail: 'The Wrens · Single',
              maybeDurationMs: Option.some(180_000),
            },
          ],
          startIndex: 1,
        }),
      ),
    )
  })

  test('a link to a teaser says it is coming soon', () => {
    scene(
      { update, view: streamView },
      given(loaded(Option.some(ghosts))),
      expect(text('“Ghosts” is coming soon.')).toExist(),
      expect(role('button', { name: '▶ Play all' })).toExist(),
    )
  })

  test('a link to a song that is not out says so', () => {
    scene(
      { update, view: streamView },
      given(loaded(Option.some(SongId.make('song-private')))),
      expect(
        text('That song isn’t out right now. Here’s everything that is.'),
      ).toExist(),
    )
  })

  test('every song can be shared, teasers too', () => {
    scene(
      { update, view: streamView },
      given(loaded(Option.none())),
      click(role('button', { name: 'Share Ghosts' })),
      Command.resolve(
        ShareSongLink,
        Message.CompletedShareSongLink({ songId: ghosts, outcome: 'Copied' }),
      ),
      expect(
        text('Link copied. Paste it anywhere to share this song.'),
      ).toExist(),
    )
  })
})

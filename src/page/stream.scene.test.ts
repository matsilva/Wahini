import { Option } from 'effect'
import {
  Command,
  altText,
  click,
  expect,
  expectOutMessage,
  given,
  role,
  scene,
  selector,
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
  profile: {
    name: 'The Wrens',
    tagline: '',
    bio: '',
    links: [],
    maybePhotoUrl: Option.none(),
  },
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

const bandPage = (profile: Partial<Catalog['profile']>) =>
  update(
    init(Option.none()).model,
    Message.SucceededLoadCatalog({
      catalog: { ...catalog, profile: { ...catalog.profile, ...profile } },
    }),
  ).model

describe('the band page', () => {
  test('shows the photo, a link icon per link and the bio', () => {
    scene(
      { update, view: streamView },
      given(
        bandPage({
          bio: 'Three friends and a van.',
          links: [
            { label: '', url: 'https://instagram.com/wrens' },
            { label: 'Booking', url: 'mailto:book@wrens.example' },
          ],
          maybePhotoUrl: Option.some('/api/photos/abc'),
        }),
      ),
      expect(altText('The Wrens')).toHaveAttr('src', '/api/photos/abc'),
      expect(role('link', { name: 'Instagram' })).toHaveAttr(
        'href',
        'https://instagram.com/wrens',
      ),
      expect(role('link', { name: 'Instagram' })).toHaveAttr(
        'target',
        '_blank',
      ),
      expect(role('link', { name: 'Booking' })).toHaveAttr(
        'href',
        'mailto:book@wrens.example',
      ),
      expect(role('region', { name: 'About' })).toContainText(
        'Three friends and a van.',
      ),
    )
  })

  test('still looks finished with no photo, links or bio', () => {
    scene(
      { update, view: streamView },
      given(loaded(Option.none())),
      expect(role('heading', { name: 'The Wrens' })).toExist(),
      expect(selector('img')).toBeAbsent(),
      expect(role('list', { name: 'Links' })).toBeAbsent(),
      expect(role('region', { name: 'About' })).toBeAbsent(),
      expect(role('button', { name: '▶ Play all' })).toExist(),
    )
  })
})

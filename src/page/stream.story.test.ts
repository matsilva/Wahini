import { Option } from 'effect'
import { Command, given, message, model, story } from 'foldkit/story'
import { modifyFields } from 'foldkit/struct'
import { describe, expect, test } from 'vitest'

import { LinkShare } from '../shareLink'
import { type Catalog, PublicTrack, SongId, TakeId } from '../shared/domain'
import {
  Message,
  ScrollToLinkedSong,
  ShareSongLink,
  init,
  linkedSongTitle,
  update,
} from './stream'

const nightDrive = SongId.make('song-night-drive')
const ghosts = SongId.make('song-ghosts')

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
      songId: nightDrive,
      takeId: TakeId.make('take-1'),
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

describe('a song link', () => {
  test('scrolls to its song once the page loads', () => {
    story(
      update,
      given(init(Option.some(nightDrive)).model),
      message(Message.SucceededLoadCatalog({ catalog })),
      Command.expectExact(ScrollToLinkedSong({ songId: nightDrive })),
      Command.resolve(
        ScrollToLinkedSong,
        Message.CompletedScrollToLinkedSong(),
      ),
      model(page => {
        expect(linkedSongTitle(page)).toEqual(Option.some('Night Drive'))
      }),
    )
  })

  test('to a song that is not public scrolls nowhere', () => {
    story(
      update,
      given(init(Option.some(SongId.make('song-private'))).model),
      message(Message.SucceededLoadCatalog({ catalog })),
      Command.expectNone(),
      model(page => {
        expect(linkedSongTitle(page)).toEqual(Option.none())
      }),
    )
  })
})

describe('sharing a song', () => {
  test('copies its link, titled with the artist', () => {
    story(
      update,
      given(loaded(Option.none())),
      message(Message.ClickedShareSong({ songId: ghosts, title: 'Ghosts' })),
      Command.expectExact(
        ShareSongLink({ songId: ghosts, title: 'Ghosts · The Wrens' }),
      ),
      model(page => {
        expect(page.maybeSongShare).toEqual(
          Option.some({ songId: ghosts, share: LinkShare.Sharing() }),
        )
      }),
      Command.resolve(
        ShareSongLink,
        Message.CompletedShareSongLink({ songId: ghosts, outcome: 'Copied' }),
      ),
      model(page => {
        expect(page.maybeSongShare).toEqual(
          Option.some({ songId: ghosts, share: LinkShare.Copied() }),
        )
      }),
    )
  })

  test('a closed share sheet puts the button back', () => {
    story(
      update,
      given(loaded(Option.none())),
      message(
        Message.ClickedShareSong({ songId: nightDrive, title: 'Night Drive' }),
      ),
      Command.resolve(
        ShareSongLink,
        Message.CompletedShareSongLink({
          songId: nightDrive,
          outcome: 'Cancelled',
        }),
      ),
      model(page => {
        expect(page.maybeSongShare).toEqual(
          Option.some({ songId: nightDrive, share: LinkShare.Idle() }),
        )
      }),
    )
  })

  test('a failure explains itself', () => {
    story(
      update,
      given(loaded(Option.none())),
      message(
        Message.ClickedShareSong({ songId: nightDrive, title: 'Night Drive' }),
      ),
      Command.resolve(
        ShareSongLink,
        Message.FailedShareSongLink({
          songId: nightDrive,
          reason: 'Couldn’t copy the link.',
        }),
      ),
      model(page => {
        expect(page.maybeSongShare).toEqual(
          Option.some({
            songId: nightDrive,
            share: LinkShare.Failed({ reason: 'Couldn’t copy the link.' }),
          }),
        )
      }),
    )
  })

  test('waits for one share to finish before starting another', () => {
    story(
      update,
      given(
        modifyFields(loaded(Option.none()), {
          maybeSongShare: () =>
            Option.some({ songId: nightDrive, share: LinkShare.Sharing() }),
        }),
      ),
      message(Message.ClickedShareSong({ songId: ghosts, title: 'Ghosts' })),
      Command.expectNone(),
    )
  })

  test('a result for another song changes nothing', () => {
    const copiedGhosts = modifyFields(loaded(Option.none()), {
      maybeSongShare: () =>
        Option.some({ songId: ghosts, share: LinkShare.Copied() }),
    })
    story(
      update,
      given(copiedGhosts),
      message(
        Message.FailedShareSongLink({ songId: nightDrive, reason: 'Late' }),
      ),
      model(page => {
        expect(page).toEqual(copiedGhosts)
      }),
    )
  })
})

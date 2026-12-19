import { Option } from 'effect'
import {
  Command,
  click,
  expect,
  given,
  role,
  scene,
  text,
  withViewInputs,
} from 'foldkit/scene'
import { describe, test } from 'vitest'

import * as Deck from '../deck'
import { type SongDetail, SongId, TakeId } from '../shared/domain'
import {
  Message,
  PrepareTakeFile,
  SaveTakeFile,
  ShareSongLink,
  ShareTakeFile,
  init,
  update,
  view,
} from './song'

const songId = SongId.make('song-1')
const takeId = TakeId.make('take-3')

const detail: SongDetail = {
  song: {
    id: songId,
    title: 'Night Drive',
    status: 'Private',
    maybeAlbumId: Option.none(),
    maybeTrackNumber: Option.none(),
    maybePrimaryTakeId: Option.some(takeId),
    createdAt: 1_000,
    updatedAt: 1_000,
  },
  takes: [
    {
      id: takeId,
      songId,
      number: 3,
      maybeLabel: Option.some('slow'),
      source: 'Recording',
      mimeType: 'audio/webm;codecs=opus',
      sizeBytes: 4_000,
      maybeDurationMs: Option.some(60_000),
      createdAt: 1_000,
    },
  ],
  lyricVersions: [],
  albums: [],
}

const loaded = update(
  init(songId).model,
  Message.SucceededLoadSong({ detail }),
).model

const songView = withViewInputs(view, {
  isPlayerActive: false,
  deck: Deck.initModel(),
})()

const wav = new File(
  [new Uint8Array(2 * 1024 * 1024)],
  'Night Drive - TK 03 (slow).wav',
  {
    type: 'audio/wav',
  },
)

const prepared = (canShare: boolean) =>
  Message.SucceededPrepareTakeFile({
    takeId,
    file: wav,
    maybeNote: Option.none(),
    canShare,
  })

describe('song page downloads', () => {
  test('a take is prepared as a named file, then saved with a tap', () => {
    scene(
      { update, view: songView },
      given(loaded),
      click(role('button', { name: 'Download TK 03' })),
      expect(text('Preparing TK 03…')).toExist(),
      Command.resolve(PrepareTakeFile, prepared(false)),
      expect(text('Night Drive - TK 03 (slow).wav')).toExist(),
      expect(text('WAV · 2.0 MB')).toExist(),
      expect(role('button', { name: 'Share…' })).toBeAbsent(),
      click(role('button', { name: '↓ Save file' })),
      Command.resolve(SaveTakeFile, Message.CompletedSaveTakeFile()),
      click(role('button', { name: 'Close download' })),
      expect(text('Night Drive - TK 03 (slow).wav')).toBeAbsent(),
    )
  })

  test('phones that can share files offer the share sheet', () => {
    scene(
      { update, view: songView },
      given(loaded),
      click(role('button', { name: 'Download TK 03' })),
      Command.resolve(PrepareTakeFile, prepared(true)),
      click(role('button', { name: 'Share…' })),
      Command.resolve(ShareTakeFile, Message.CompletedShareTakeFile()),
      expect(text('Night Drive - TK 03 (slow).wav')).toExist(),
    )
  })

  test('a failed download can be retried', () => {
    scene(
      { update, view: songView },
      given(loaded),
      click(role('button', { name: 'Download TK 03' })),
      Command.resolve(
        PrepareTakeFile,
        Message.FailedPrepareTakeFile({
          takeId,
          reason: 'Could not fetch the audio. Try again.',
        }),
      ),
      expect(text('Could not fetch the audio. Try again.')).toExist(),
      click(role('button', { name: 'Retry' })),
      expect(text('Preparing TK 03…')).toExist(),
      Command.resolve(PrepareTakeFile, prepared(false)),
      expect(text('Night Drive - TK 03 (slow).wav')).toExist(),
    )
  })
})

const withStatus = (status: SongDetail['song']['status']) =>
  update(
    init(songId).model,
    Message.SucceededLoadSong({
      detail: { ...detail, song: { ...detail.song, status } },
    }),
  ).model

describe('song page share link', () => {
  test('a private song has no link to share', () => {
    scene(
      { update, view: songView },
      given(loaded),
      expect(role('button', { name: 'Share Night Drive' })).toBeAbsent(),
    )
  })

  test('a released song copies its public link', () => {
    scene(
      { update, view: songView },
      given(withStatus('Released')),
      click(role('button', { name: 'Share Night Drive' })),
      expect(text('Sharing…')).toExist(),
      Command.resolve(
        ShareSongLink,
        Message.CompletedShareSongLink({ outcome: 'Copied' }),
      ),
      expect(text('✓ Copied')).toExist(),
      expect(
        text('Link copied. It opens this song on your public page.'),
      ).toExist(),
    )
  })

  test('a failed copy shows the link to copy by hand', () => {
    scene(
      { update, view: songView },
      given(withStatus('Shadow')),
      click(role('button', { name: 'Share Night Drive' })),
      Command.resolve(
        ShareSongLink,
        Message.FailedShareSongLink({
          reason:
            'Couldn’t copy the link. Here it is: https://example.com/listen/song-1',
        }),
      ),
      expect(
        text(
          'Couldn’t copy the link. Here it is: https://example.com/listen/song-1',
        ),
      ).toExist(),
    )
  })
})

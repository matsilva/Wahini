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
import { modifyFields } from 'foldkit/struct'
import { describe, test } from 'vitest'

import {
  Deck,
  DropStashedTake,
  Message,
  StashTake,
  StopRecording,
  initModel,
  songStripView,
  update,
  view,
} from './deck'
import { SongId } from './shared/domain'
import type { StashedTake } from './stash'

const take: StashedTake = {
  id: 'stash-1',
  audio: new Blob(['audio'], { type: 'audio/webm' }),
  durationMs: 3000,
  capturedAt: 1_000,
}

describe('deck view', () => {
  test('an unsaved take is discarded from the list after confirming', () => {
    scene(
      { update, view },
      given(modifyFields(initModel(), { stashed: () => [take] })),
      expect(text('1 unsaved on this device')).toExist(),
      click(role('button', { name: /^Discard Idea/ })),
      expect(role('alertdialog')).toExist(),
      click(role('button', { name: 'Keep' })),
      expect(role('alertdialog')).toBeAbsent(),
      click(role('button', { name: /^Discard Idea/ })),
      click(role('button', { name: 'Discard' })),
      Command.resolve(DropStashedTake, Message.CompletedDropStashedTake()),
      expect(text('1 unsaved on this device')).toBeAbsent(),
    )
  })

  test('a new take on an existing song can be discarded after it stops', () => {
    const songId = SongId.make('song-1')
    scene(
      { update, view },
      given(
        modifyFields(initModel(), {
          deck: () =>
            Deck.Captured({
              take,
              step: { _tag: 'Confirming', songId, title: 'Night Drive' },
            }),
          stashed: () => [take],
          maybePresetSongId: () => Option.some(songId),
        }),
      ),
      expect(role('button', { name: 'Confirm' })).toExist(),
      click(role('button', { name: 'Discard this take' })),
      expect(role('button', { name: 'Confirm' })).toBeAbsent(),
      click(role('button', { name: 'Discard' })),
      Command.resolve(DropStashedTake, Message.CompletedDropStashedTake()),
      expect(text('Tap to record')).toExist(),
    )
  })

  test('the song strip records, stops, and offers save or discard for the song', () => {
    const songId = SongId.make('song-1')
    const stripView = withViewInputs(songStripView, {
      songId,
      songTitle: 'Night Drive',
    })()
    scene(
      { update, view: stripView },
      given(
        modifyFields(initModel(), {
          deck: () =>
            Deck.Recording({ accumulatedMs: 0, segmentStartedAt: 1_000 }),
          clockMs: () => 4_000,
          maybePresetSongId: () => Option.some(songId),
        }),
      ),
      expect(text('00:03')).toExist(),
      click(role('button', { name: 'Stop and keep this take' })),
      Command.resolve(StopRecording, Message.CompletedStopRecording({ take })),
      Command.resolve(StashTake, Message.CompletedStashTake()),
      expect(
        role('button', { name: 'Save this take to Night Drive' }),
      ).toExist(),
      click(role('button', { name: 'Discard this take' })),
      expect(role('alertdialog')).toExist(),
      click(role('button', { name: 'Discard' })),
      Command.resolve(DropStashedTake, Message.CompletedDropStashedTake()),
      expect(role('button', { name: 'Record a take' })).toExist(),
    )
  })

  test('the song strip shows the count-in and can cancel it', () => {
    const songId = SongId.make('song-1')
    const stripView = withViewInputs(songStripView, {
      songId,
      songTitle: 'Night Drive',
    })()
    scene(
      { update, view: stripView },
      given(
        modifyFields(initModel(), {
          deck: () => Deck.CountingIn({ remainingSeconds: 3 }),
          maybePresetSongId: () => Option.some(songId),
        }),
      ),
      expect(text('Count-in')).toExist(),
      expect(text('3')).toExist(),
      click(role('button', { name: 'Cancel count-in' })),
      expect(role('button', { name: 'Record a take' })).toExist(),
    )
  })

  test('the recorder display counts in, and the big button cancels', () => {
    scene(
      { update, view },
      given(
        modifyFields(initModel(), {
          deck: () => Deck.CountingIn({ remainingSeconds: 2 }),
        }),
      ),
      expect(text('Count-in')).toExist(),
      expect(text('2')).toExist(),
      click(role('button', { name: 'Cancel count-in' })),
      expect(text('Tap to record')).toExist(),
    )
  })
})

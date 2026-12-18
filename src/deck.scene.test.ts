import { Option } from 'effect'
import { Command, click, expect, given, role, scene, text } from 'foldkit/scene'
import { modifyFields } from 'foldkit/struct'
import { describe, test } from 'vitest'

import { Deck, DropStashedTake, Message, initModel, update, view } from './deck'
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
})

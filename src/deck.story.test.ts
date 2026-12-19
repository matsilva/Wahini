import { Option } from 'effect'
import {
  Command,
  expectNoOutMessage,
  expectOutMessage,
  given,
  message,
  model,
  story,
} from 'foldkit/story'
import { modifyFields } from 'foldkit/struct'
import { describe, expect, test } from 'vitest'

import {
  Deck,
  DropStashedTake,
  Message,
  OutMessage,
  PauseRecording,
  ResumeRecording,
  StartRecording,
  StashTake,
  StopRecording,
  UploadCapturedTake,
  informMicrophoneAcquired,
  informRecorderSettingsSaved,
  initModel,
  update,
} from './deck'
import { SongId } from './shared/domain'
import type { StashedTake } from './stash'

const take: StashedTake = {
  id: 'stash-1',
  audio: new Blob(['audio'], { type: 'audio/webm' }),
  durationMs: 3000,
  capturedAt: 1_000,
}

const recordingModel = modifyFields(initModel(), {
  deck: () => Deck.Recording({ accumulatedMs: 0, segmentStartedAt: 1_000 }),
  clockMs: () => 1_000,
})

const songId = SongId.make('song-1')

describe('deck', () => {
  test('with the count-in off, recording starts once the microphone is acquired', () => {
    const noCountIn = informRecorderSettingsSaved(initModel(), {
      countInSeconds: 0,
    }).model
    const armed = update(noCountIn, Message.ClickedRecord())
    expect(armed.model.deck._tag).toBe('Arming')
    expect(armed.commands ?? []).toHaveLength(0)

    const started = informMicrophoneAcquired(armed.model)
    expect(Array.from(started.commands ?? [], command => command.name)).toEqual(
      ['StartRecording'],
    )
  })

  test('the count-in defaults to 3 seconds and counts down before recording starts', () => {
    const armed = update(initModel(), Message.ClickedRecord())
    const counting = informMicrophoneAcquired(armed.model)
    expect(counting.model.deck).toEqual(
      Deck.CountingIn({ remainingSeconds: 3 }),
    )
    expect(counting.commands ?? []).toHaveLength(0)

    story(
      update,
      given(counting.model),
      message(Message.TickedCountIn()),
      message(Message.TickedCountIn()),
      model(atOne => {
        expect(atOne.deck).toEqual(Deck.CountingIn({ remainingSeconds: 1 }))
      }),
      Command.expectNone(),
      message(Message.TickedCountIn()),
      Command.expectExact(StartRecording),
      Command.resolve(
        StartRecording,
        Message.CompletedStartRecording({ atMs: 5_000 }),
      ),
      message(Message.TickedCountIn()),
      Command.expectNone(),
      model(recording => {
        expect(recording.deck).toEqual(
          Deck.Recording({ accumulatedMs: 0, segmentStartedAt: 5_000 }),
        )
      }),
    )
  })

  test('a beat that lands while the recorder is starting does not start it twice', () => {
    const starting = update(
      modifyFields(initModel(), {
        deck: () => Deck.CountingIn({ remainingSeconds: 0 }),
      }),
      Message.TickedCountIn(),
    )
    expect(starting.commands ?? []).toHaveLength(0)
  })

  test('the count-in follows the saved setting', () => {
    const armed = update(
      informRecorderSettingsSaved(initModel(), { countInSeconds: 5 }).model,
      Message.ClickedRecord(),
    )
    expect(informMicrophoneAcquired(armed.model).model.deck).toEqual(
      Deck.CountingIn({ remainingSeconds: 5 }),
    )
  })

  test('cancelling the count-in returns to ready and ignores a late start', () => {
    story(
      update,
      given(
        modifyFields(initModel(), {
          deck: () => Deck.CountingIn({ remainingSeconds: 2 }),
        }),
      ),
      message(Message.ClickedRecord()),
      model(stillCounting => {
        expect(stillCounting.deck._tag).toBe('CountingIn')
      }),
      message(Message.ClickedCancelCountIn()),
      model(ready => {
        expect(ready.deck._tag).toBe('Ready')
      }),
      message(Message.TickedCountIn()),
      message(Message.CompletedStartRecording({ atMs: 9_000 })),
      message(
        Message.FailedAcquireMicrophone({
          reason: 'Recording could not start.',
        }),
      ),
      model(ready => {
        expect(ready.deck._tag).toBe('Ready')
      }),
      Command.expectNone(),
    )
  })

  test('pausing holds the clock and resuming continues from it', () => {
    story(
      update,
      given(recordingModel),
      message(Message.Ticked({ nowMs: 3_000, level: 0.4 })),
      message(Message.ClickedPause()),
      Command.expectExact(PauseRecording),
      Command.resolve(
        PauseRecording,
        Message.CompletedPauseRecording({ atMs: 3_000 }),
      ),
      model(paused => {
        expect(paused.deck).toEqual(Deck.Paused({ accumulatedMs: 2_000 }))
      }),
      message(Message.ClickedRecord()),
      Command.expectExact(ResumeRecording),
      Command.resolve(
        ResumeRecording,
        Message.CompletedResumeRecording({ atMs: 60_000 }),
      ),
      message(Message.Ticked({ nowMs: 61_000, level: 0.4 })),
      message(Message.ClickedStop()),
      model(stopping => {
        expect(stopping.deck).toEqual(Deck.Stopping({ accumulatedMs: 3_000 }))
      }),
      Command.expectExact(StopRecording),
      Command.resolve(StopRecording, Message.CompletedStopRecording({ take })),
      Command.expectExact(StashTake),
      Command.resolve(StashTake, Message.CompletedStashTake()),
      model(captured => {
        expect(captured.deck._tag).toBe('Captured')
        expect(captured.stashed).toEqual([take])
      }),
      expectNoOutMessage(),
    )
  })

  test('saving as a new song uploads it, clears the stash, and reports the song', () => {
    story(
      update,
      given(
        modifyFields(initModel(), {
          deck: () => Deck.Captured({ take, step: { _tag: 'Choosing' } }),
          stashed: () => [take],
        }),
      ),
      message(Message.ClickedNewSong()),
      message(Message.ChangedNewSongTitle({ value: '  Night Drive  ' })),
      message(Message.SubmittedNewSong()),
      model(saving => {
        expect(saving.deck._tag === 'Captured' && saving.deck.step).toEqual({
          _tag: 'Saving',
          target: { _tag: 'NewSong', title: 'Night Drive' },
        })
      }),
      Command.expectExact(UploadCapturedTake),
      Command.resolve(
        UploadCapturedTake,
        Message.SucceededUploadTake({ songId, stashId: take.id }),
      ),
      expectOutMessage(OutMessage.SavedTake({ songId })),
      model(saved => {
        expect(saved.deck._tag).toBe('Ready')
        expect(saved.stashed).toEqual([])
      }),
      Command.expectExact(DropStashedTake),
      Command.resolve(DropStashedTake, Message.CompletedDropStashedTake()),
    )
  })

  test('a failed upload keeps the take on the device so it can be retried', () => {
    story(
      update,
      given(
        modifyFields(initModel(), {
          deck: () => Deck.Captured({ take, step: { _tag: 'Choosing' } }),
          stashed: () => [take],
          maybePresetSongId: () => Option.some(songId),
        }),
      ),
      message(Message.SelectedSong({ songId, title: 'Night Drive' })),
      message(Message.ClickedConfirmAttach()),
      Command.expectExact(UploadCapturedTake),
      Command.resolve(
        UploadCapturedTake,
        Message.FailedUploadTake({ reason: 'No connection.' }),
      ),
      model(failed => {
        expect(failed.stashed).toEqual([take])
        expect(failed.deck._tag === 'Captured' && failed.deck.step._tag).toBe(
          'Failed',
        )
      }),
      message(Message.ClickedRetrySave()),
      Command.expectExact(UploadCapturedTake),
      Command.resolve(
        UploadCapturedTake,
        Message.SucceededUploadTake({ songId, stashId: take.id }),
      ),
      expectOutMessage(OutMessage.SavedTake({ songId })),
      Command.resolve(DropStashedTake, Message.CompletedDropStashedTake()),
    )
  })

  test('a captured take can be discarded after confirming, from every save step but an upload', () => {
    const steps = [
      { _tag: 'Choosing' as const },
      { _tag: 'NamingSong' as const, title: 'Idea' },
      { _tag: 'Confirming' as const, songId, title: 'Night Drive' },
      {
        _tag: 'Failed' as const,
        target: { _tag: 'ExistingSong' as const, songId, title: 'Night Drive' },
        reason: 'No connection.',
      },
    ]
    steps.forEach(step =>
      story(
        update,
        given(
          modifyFields(initModel(), {
            deck: () => Deck.Captured({ take, step }),
            stashed: () => [take],
            maybePresetSongId: () => Option.some(songId),
          }),
        ),
        message(Message.ClickedDiscard({ id: take.id })),
        model(confirming => {
          expect(confirming.deck._tag).toBe('Captured')
          expect(confirming.maybePendingDiscardId).toEqual(Option.some(take.id))
        }),
        message(Message.ClickedConfirmDiscard()),
        Command.expectExact(DropStashedTake),
        Command.resolve(DropStashedTake, Message.CompletedDropStashedTake()),
        model(discarded => {
          expect(discarded.deck._tag).toBe('Ready')
          expect(discarded.stashed).toEqual([])
          expect(discarded.maybePendingDiscardId).toEqual(Option.none())
          expect(discarded.maybePresetSongId).toEqual(Option.some(songId))
        }),
        expectNoOutMessage(),
      ),
    )
  })

  test('keeping a take cancels the discard', () => {
    story(
      update,
      given(
        modifyFields(initModel(), {
          deck: () => Deck.Captured({ take, step: { _tag: 'Choosing' } }),
          stashed: () => [take],
        }),
      ),
      message(Message.ClickedDiscard({ id: take.id })),
      message(Message.ClickedKeepTake()),
      model(kept => {
        expect(kept.deck._tag).toBe('Captured')
        expect(kept.stashed).toEqual([take])
        expect(kept.maybePendingDiscardId).toEqual(Option.none())
      }),
      message(Message.ClickedConfirmDiscard()),
      model(stillKept => {
        expect(stillKept.deck._tag).toBe('Captured')
      }),
    )
  })

  test('a take that is uploading cannot be discarded', () => {
    story(
      update,
      given(
        modifyFields(initModel(), {
          deck: () =>
            Deck.Captured({
              take,
              step: {
                _tag: 'Saving',
                target: { _tag: 'NewSong', title: 'Night Drive' },
              },
            }),
          stashed: () => [take],
        }),
      ),
      message(Message.ClickedDiscard({ id: take.id })),
      message(Message.ClickedConfirmDiscard()),
      model(saving => {
        expect(saving.deck._tag).toBe('Captured')
        expect(saving.stashed).toEqual([take])
        expect(saving.maybePendingDiscardId).toEqual(Option.none())
      }),
    )
  })

  test('an unsaved take on the device can be discarded from the list', () => {
    const other: StashedTake = { ...take, id: 'stash-2', capturedAt: 2_000 }
    story(
      update,
      given(modifyFields(initModel(), { stashed: () => [take, other] })),
      message(Message.ClickedDiscard({ id: other.id })),
      message(Message.ClickedConfirmDiscard()),
      Command.expectExact(DropStashedTake),
      Command.resolve(DropStashedTake, Message.CompletedDropStashedTake()),
      model(discarded => {
        expect(discarded.deck._tag).toBe('Ready')
        expect(discarded.stashed).toEqual([take])
      }),
    )
  })

  test('recording from a song page arms the deck for that song', () => {
    story(
      update,
      given(initModel()),
      message(Message.ClickedRecordForSong({ songId })),
      model(armed => {
        expect(armed.deck._tag).toBe('Arming')
        expect(armed.maybePresetSongId).toEqual(Option.some(songId))
      }),
    )
    story(
      update,
      given(recordingModel),
      message(Message.ClickedRecordForSong({ songId })),
      model(rolling => {
        expect(rolling.deck._tag).toBe('Recording')
        expect(rolling.maybePresetSongId).toEqual(Option.none())
      }),
    )
  })

  test('a take recorded on a song page saves straight to that song', () => {
    story(
      update,
      given(
        modifyFields(initModel(), {
          deck: () => Deck.Captured({ take, step: { _tag: 'Choosing' } }),
          stashed: () => [take],
          maybePresetSongId: () => Option.some(songId),
          maybePendingDiscardId: () => Option.some(take.id),
        }),
      ),
      message(Message.ClickedSaveToSong({ songId, title: 'Night Drive' })),
      model(saving => {
        expect(saving.maybePendingDiscardId).toEqual(Option.none())
        expect(saving.deck._tag === 'Captured' && saving.deck.step).toEqual({
          _tag: 'Saving',
          target: { _tag: 'ExistingSong', songId, title: 'Night Drive' },
        })
      }),
      Command.expectExact(UploadCapturedTake),
      Command.resolve(
        UploadCapturedTake,
        Message.SucceededUploadTake({ songId, stashId: take.id }),
      ),
      expectOutMessage(OutMessage.SavedTake({ songId })),
      Command.resolve(DropStashedTake, Message.CompletedDropStashedTake()),
      model(saved => {
        expect(saved.deck._tag).toBe('Ready')
        expect(saved.stashed).toEqual([])
      }),
    )
  })
})

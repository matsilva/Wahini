import { Option } from 'effect'
import { Command, given, message, model, story } from 'foldkit/story'
import { describe, expect, test } from 'vitest'

import {
  LoadTrack,
  Message,
  SEEK_SCALE,
  Scrub,
  Seek,
  type Track,
  initModel,
  playQueue,
  update,
} from './player'
import { TakeId } from './shared/domain'

const recordedTrack: Track = {
  takeId: TakeId.make('take-7'),
  title: 'Ghosts in the snow',
  detail: 'TK 07 · Primary',
  maybeDurationMs: Option.some(105_000),
}

const playing = playQueue(initModel(), [recordedTrack], 0).model

describe('player', () => {
  test('a recorded take shows its saved length while the browser reports none', () => {
    expect(playing.durationMs).toBe(105_000)
    story(
      update,
      given(playing),
      message(
        Message.AudioReportedTime({
          positionMs: 10_000,
          maybeDurationMs: Option.none(),
        }),
      ),
      model(reported => {
        expect(reported.positionMs).toBe(10_000)
        expect(reported.durationMs).toBe(105_000)
      }),
      message(
        Message.AudioReportedTime({
          positionMs: 10_250,
          maybeDurationMs: Option.some(105_400),
        }),
      ),
      model(learned => {
        expect(learned.durationMs).toBe(105_400)
      }),
    )
  })

  test('dragging moves only the thumb; releasing seeks once to the dragged point', () => {
    story(
      update,
      given(playing),
      message(Message.ChangedSeekPosition({ value: `${SEEK_SCALE / 4}` })),
      model(dragging => {
        expect(dragging.scrub).toEqual(Scrub.Dragging({ positionMs: 26_250 }))
        expect(dragging.positionMs).toBe(0)
      }),
      Command.expectNone(),
      message(
        Message.AudioReportedTime({
          positionMs: 12_000,
          maybeDurationMs: Option.none(),
        }),
      ),
      model(stillDragging => {
        expect(stillDragging.scrub).toEqual(
          Scrub.Dragging({ positionMs: 26_250 }),
        )
      }),
      message(Message.CommittedSeekPosition({ value: `${SEEK_SCALE / 2}` })),
      Command.expectExact(Seek({ positionMs: 52_500 })),
      model(seeking => {
        expect(seeking.scrub).toEqual(Scrub.Seeking({ positionMs: 52_500 }))
      }),
      Command.resolve(Seek, Message.CompletedSeek()),
      message(
        Message.AudioReportedTime({
          positionMs: 12_250,
          maybeDurationMs: Option.none(),
        }),
      ),
      model(stale => {
        expect(stale.scrub).toEqual(Scrub.Seeking({ positionMs: 52_500 }))
      }),
      message(Message.AudioSeeked()),
      message(
        Message.AudioReportedTime({
          positionMs: 52_500,
          maybeDurationMs: Option.none(),
        }),
      ),
      model(settled => {
        expect(settled.scrub).toEqual(Scrub.Idle())
        expect(settled.positionMs).toBe(52_500)
      }),
    )
  })

  test('seeking is clamped to the take and ignored until its length is known', () => {
    story(
      update,
      given(playing),
      message(Message.CommittedSeekPosition({ value: `${SEEK_SCALE * 2}` })),
      Command.expectExact(Seek({ positionMs: 105_000 })),
      Command.resolve(Seek, Message.CompletedSeek()),
    )
    story(
      update,
      given(
        playQueue(
          initModel(),
          [{ ...recordedTrack, maybeDurationMs: Option.none() }],
          0,
        ).model,
      ),
      message(Message.ChangedSeekPosition({ value: '500' })),
      message(Message.CommittedSeekPosition({ value: '500' })),
      Command.expectNone(),
      model(unknown => {
        expect(unknown.scrub).toEqual(Scrub.Idle())
        expect(unknown.positionMs).toBe(0)
      }),
    )
  })

  test('starting a track loads it with its saved length', () => {
    const started = playQueue(initModel(), [recordedTrack], 0)
    expect(Array.from(started.commands ?? [], command => command.name)).toEqual(
      [LoadTrack.name],
    )
  })
})

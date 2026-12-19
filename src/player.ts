import { Array, Effect, Number, Option, Queue, Schema, Stream } from 'effect'
import { Command, ManagedResource, Submodel, type Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import { takeAudioPath } from './shared/api'
import { TakeId, formatDuration } from './shared/domain'

// DOMAIN

export const Track = Schema.Struct({
  takeId: TakeId,
  title: Schema.String,
  detail: Schema.String,
  maybeDurationMs: Schema.Option(Schema.Number),
})
export type Track = typeof Track.Type

export const AudioElement =
  ManagedResource.tag<HTMLAudioElement>()('AudioElement')
export type AudioElementService = ManagedResource.ServiceOf<typeof AudioElement>

// MODEL

export const Playback = defineTaggedUnion({
  Stopped: {},
  Loading: {},
  Playing: {},
  Paused: {},
  Failed: { reason: Schema.String },
})
export type Playback = typeof Playback.Type

export const AudioState = defineTaggedUnion({
  Starting: {},
  Ready: {},
  Unavailable: { reason: Schema.String },
})
export type AudioState = typeof AudioState.Type

// NOTE: While the seek bar is held, the thumb follows the finger and the
// audio keeps its own time; one seek is sent on release. Until the audio
// reports that seek finished, the bar keeps showing the target so late time
// reports cannot snap the thumb back.
export const Scrub = defineTaggedUnion({
  Idle: {},
  Dragging: { positionMs: Schema.Number },
  Seeking: { positionMs: Schema.Number },
})
export type Scrub = typeof Scrub.Type

export const Model = Schema.Struct({
  audio: AudioState,
  queue: Schema.Array(Track),
  index: Schema.Number,
  playback: Playback,
  positionMs: Schema.Number,
  durationMs: Schema.Number,
  scrub: Scrub,
})
export type Model = typeof Model.Type

export const initModel = (): Model => ({
  audio: AudioState.Starting(),
  queue: [],
  index: 0,
  playback: Playback.Stopped(),
  positionMs: 0,
  durationMs: 0,
  scrub: Scrub.Idle(),
})

// MESSAGE

export const Message = defineMessageUnion({
  ClickedTogglePlay: {},
  ClickedNext: {},
  ClickedPrevious: {},
  ClickedClose: {},
  ClickedTrack: { index: Schema.Number },
  ChangedSeekPosition: { value: Schema.String },
  CommittedSeekPosition: { value: Schema.String },
  AudioReportedTime: {
    positionMs: Schema.Number,
    maybeDurationMs: Schema.Option(Schema.Number),
  },
  AudioSeeked: {},
  AudioStartedPlaying: {},
  AudioPaused: {},
  AudioEnded: {},
  AudioFailed: {},
  MediaSessionRequestedNext: {},
  MediaSessionRequestedPrevious: {},
  CompletedLoadTrack: {},
  CompletedResume: {},
  CompletedPause: {},
  CompletedSeek: {},
  CompletedStopAudio: {},
  FailedPlay: { reason: Schema.String },
})
export type Message = typeof Message.Type

// COMMAND

const describePlayError = (error: unknown): string =>
  error instanceof Error && error.name === 'NotAllowedError'
    ? 'Tap play to start audio.'
    : 'This take could not be played.'

export const LoadTrack = Command.define('LoadTrack', {
  args: { track: Track },
  messages: [Message.CompletedLoadTrack, Message.FailedPlay],
  execute: ({ track }) =>
    AudioElement.get.pipe(
      Effect.flatMap(audio =>
        Effect.tryPromise({
          try: () => {
            audio.src = takeAudioPath(track.takeId)
            if ('mediaSession' in navigator) {
              navigator.mediaSession.metadata = new MediaMetadata({
                title: track.title,
                artist: track.detail,
              })
            }
            return audio.play()
          },
          catch: describePlayError,
        }),
      ),
      Effect.as(Message.CompletedLoadTrack()),
      Effect.catchTag('ResourceNotAvailable', () =>
        Effect.succeed(
          Message.FailedPlay({ reason: 'Audio is still starting.' }),
        ),
      ),
      Effect.catch(reason => Effect.succeed(Message.FailedPlay({ reason }))),
    ),
})

const Resume = Command.define('Resume', {
  messages: [Message.CompletedResume, Message.FailedPlay],
  execute: AudioElement.get.pipe(
    Effect.flatMap(audio =>
      Effect.tryPromise({ try: () => audio.play(), catch: describePlayError }),
    ),
    Effect.as(Message.CompletedResume()),
    Effect.catchTag('ResourceNotAvailable', () =>
      Effect.succeed(
        Message.FailedPlay({ reason: 'Audio is still starting.' }),
      ),
    ),
    Effect.catch(reason => Effect.succeed(Message.FailedPlay({ reason }))),
  ),
})

const Pause = Command.define('Pause', {
  messages: [Message.CompletedPause],
  execute: AudioElement.get.pipe(
    Effect.tap(audio => Effect.sync(() => audio.pause())),
    Effect.as(Message.CompletedPause()),
    Effect.orElseSucceed(() => Message.CompletedPause()),
  ),
})

const StopAudio = Command.define('StopAudio', {
  messages: [Message.CompletedStopAudio],
  execute: AudioElement.get.pipe(
    Effect.tap(audio =>
      Effect.sync(() => {
        audio.pause()
        audio.removeAttribute('src')
        audio.load()
      }),
    ),
    Effect.as(Message.CompletedStopAudio()),
    Effect.orElseSucceed(() => Message.CompletedStopAudio()),
  ),
})

export const Seek = Command.define('Seek', {
  args: { positionMs: Schema.Number },
  messages: [Message.CompletedSeek],
  execute: ({ positionMs }) =>
    AudioElement.get.pipe(
      Effect.tap(audio =>
        Effect.sync(() => {
          audio.currentTime = positionMs / 1000
        }),
      ),
      Effect.as(Message.CompletedSeek()),
      Effect.orElseSucceed(() => Message.CompletedSeek()),
    ),
})

// UPDATE

export type UpdateReturn = Update.Return<Model, Message, AudioElementService>

const currentTrack = (model: Model): Option.Option<Track> =>
  Array.get(model.queue, model.index)

const knownDurationMs = (track: Track): number =>
  Option.getOrElse(track.maybeDurationMs, () => 0)

const startTrackAt = (model: Model, index: number): UpdateReturn =>
  Option.match(Array.get(model.queue, index), {
    onNone: () => ({
      model: modifyFields(model, {
        playback: () => Playback.Stopped(),
        scrub: () => Scrub.Idle(),
      }),
      commands: [StopAudio()],
    }),
    onSome: track => ({
      model: modifyFields(model, {
        index: () => index,
        playback: () => Playback.Loading(),
        positionMs: () => 0,
        durationMs: () => knownDurationMs(track),
        scrub: () => Scrub.Idle(),
      }),
      commands: [LoadTrack({ track })],
    }),
  })

export const playQueue = (
  model: Model,
  queue: ReadonlyArray<Track>,
  startIndex: number,
): UpdateReturn =>
  startTrackAt(modifyFields(model, { queue: () => queue }), startIndex)

const hasNext = (model: Model): boolean => model.index + 1 < model.queue.length

const RESTART_THRESHOLD_MS = 3000

// NOTE: The seek bar runs on a fixed scale rather than milliseconds, so its
// max never changes under a dragging thumb and the browser never clamps the
// value against a stale max while the duration is still being learned.
export const SEEK_SCALE = 1000

const seekValueToMs = (model: Model, value: string): number =>
  Number.clamp(
    (globalThis.Number(value) / SEEK_SCALE) * model.durationMs || 0,
    { minimum: 0, maximum: model.durationMs },
  )

// NOTE: Takes recorded before the server rewrote browser WebM carry no
// duration, and browsers report Infinity, or (Safari) the length of what has
// loaded so far, which can read 00:00 for the whole song. The duration saved
// with the take is the truth; the browser's figure only refines it when the
// two roughly agree, or stands in when nothing was saved.
const DURATION_TOLERANCE_RATIO = 0.05
const DURATION_TOLERANCE_MIN_MS = 1500

const isPlausibleDuration = (reportedMs: number, knownMs: number): boolean =>
  Math.abs(reportedMs - knownMs) <=
  Math.max(DURATION_TOLERANCE_MIN_MS, knownMs * DURATION_TOLERANCE_RATIO)

const reportedDurationMs = (
  model: Model,
  positionMs: number,
  maybeDurationMs: Option.Option<number>,
): number => {
  const maybeReported = Option.filter(
    maybeDurationMs,
    durationMs => globalThis.Number.isFinite(durationMs) && durationMs > 0,
  )
  const knownMs = Option.match(currentTrack(model), {
    onNone: () => 0,
    onSome: knownDurationMs,
  })
  if (knownMs > 0) {
    return Option.getOrElse(
      Option.filter(maybeReported, reportedMs =>
        isPlausibleDuration(reportedMs, knownMs),
      ),
      () => knownMs,
    )
  }
  return Option.match(maybeReported, {
    onNone: () => model.durationMs,
    onSome: reportedMs => Math.max(reportedMs, positionMs),
  })
}

const shownPositionMs = (model: Model): number =>
  Scrub.match(model.scrub, {
    Idle: () => model.positionMs,
    Dragging: ({ positionMs }) => positionMs,
    Seeking: ({ positionMs }) => positionMs,
  })

// NOTE: The root owns the audio element's lifecycle callbacks and informs the
// player through these, rather than constructing player Messages itself.
export const informAudioAcquired = (model: Model): UpdateReturn => ({
  model: modifyFields(model, { audio: () => AudioState.Ready() }),
})

export const informAudioReleased = (model: Model): UpdateReturn => ({
  model: modifyFields(model, { audio: () => AudioState.Starting() }),
})

export const informAudioFailed = (
  model: Model,
  reason: string,
): UpdateReturn => ({
  model: modifyFields(model, {
    audio: () => AudioState.Unavailable({ reason }),
  }),
})

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    ClickedTogglePlay: () =>
      Playback.match<UpdateReturn>(model.playback, {
        Playing: () => ({ model, commands: [Pause()] }),
        Loading: () => ({ model, commands: [Pause()] }),
        Paused: () => ({
          model: modifyFields(model, { playback: () => Playback.Loading() }),
          commands: [Resume()],
        }),
        Stopped: () => startTrackAt(model, model.index),
        Failed: () => startTrackAt(model, model.index),
      }),

    ClickedNext: () =>
      hasNext(model) ? startTrackAt(model, model.index + 1) : { model },

    ClickedPrevious: () =>
      model.positionMs > RESTART_THRESHOLD_MS || model.index === 0
        ? {
            model: modifyFields(model, {
              positionMs: () => 0,
              scrub: () => Scrub.Seeking({ positionMs: 0 }),
            }),
            commands: [Seek({ positionMs: 0 })],
          }
        : startTrackAt(model, model.index - 1),

    ClickedClose: () => ({
      model: modifyFields(model, {
        queue: () => [],
        index: () => 0,
        playback: () => Playback.Stopped(),
        positionMs: () => 0,
        durationMs: () => 0,
        scrub: () => Scrub.Idle(),
      }),
      commands: [StopAudio()],
    }),

    ClickedTrack: ({ index }) => startTrackAt(model, index),

    ChangedSeekPosition: ({ value }) =>
      model.durationMs > 0
        ? {
            model: modifyFields(model, {
              scrub: () =>
                Scrub.Dragging({ positionMs: seekValueToMs(model, value) }),
            }),
          }
        : { model },

    CommittedSeekPosition: ({ value }) => {
      if (model.durationMs <= 0) {
        return { model: modifyFields(model, { scrub: () => Scrub.Idle() }) }
      }
      const positionMs = seekValueToMs(model, value)
      return {
        model: modifyFields(model, {
          positionMs: () => positionMs,
          scrub: () => Scrub.Seeking({ positionMs }),
        }),
        commands: [Seek({ positionMs })],
      }
    },

    AudioReportedTime: ({ positionMs, maybeDurationMs }) => ({
      model: modifyFields(model, {
        positionMs: () => positionMs,
        durationMs: () =>
          reportedDurationMs(model, positionMs, maybeDurationMs),
      }),
    }),

    AudioSeeked: () => ({
      model: modifyFields(model, {
        scrub: () =>
          model.scrub._tag === 'Seeking' ? Scrub.Idle() : model.scrub,
      }),
    }),

    AudioStartedPlaying: () => ({
      model: modifyFields(model, { playback: () => Playback.Playing() }),
    }),

    AudioPaused: () =>
      model.playback._tag === 'Stopped'
        ? { model }
        : {
            model: modifyFields(model, { playback: () => Playback.Paused() }),
          },

    AudioEnded: () =>
      hasNext(model)
        ? startTrackAt(model, model.index + 1)
        : {
            model: modifyFields(model, {
              playback: () => Playback.Stopped(),
              positionMs: () => 0,
              scrub: () => Scrub.Idle(),
            }),
          },

    AudioFailed: () =>
      Array.isReadonlyArrayEmpty(model.queue)
        ? { model }
        : {
            model: modifyFields(model, {
              playback: () =>
                Playback.Failed({ reason: 'This take could not be played.' }),
              scrub: () => Scrub.Idle(),
            }),
          },

    MediaSessionRequestedNext: () =>
      hasNext(model) ? startTrackAt(model, model.index + 1) : { model },

    MediaSessionRequestedPrevious: () =>
      model.index === 0 ? { model } : startTrackAt(model, model.index - 1),

    FailedPlay: ({ reason }) => ({
      model: modifyFields(model, {
        playback: () => Playback.Failed({ reason }),
      }),
    }),

    CompletedLoadTrack: () => ({ model }),
    CompletedResume: () => ({ model }),
    CompletedPause: () => ({ model }),
    CompletedSeek: () => ({ model }),
    CompletedStopAudio: () => ({ model }),
  })

// MANAGED RESOURCE

export const audioResource = {
  resource: AudioElement,
  acquire: () =>
    Effect.sync(() => {
      const audio = new Audio()
      audio.preload = 'auto'
      return audio
    }),
  release: (audio: HTMLAudioElement) =>
    Effect.sync(() => {
      audio.pause()
      audio.removeAttribute('src')
    }),
}

// SUBSCRIPTION

const MEDIA_SESSION_ACTIONS: ReadonlyArray<MediaSessionAction> = [
  'play',
  'pause',
  'nexttrack',
  'previoustrack',
]

export const streamAudioEvents = (audio: HTMLAudioElement) =>
  Stream.callback<Message>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const offer = (message: Message) => Queue.offerUnsafe(queue, message)
        const reportTime = () =>
          offer(
            Message.AudioReportedTime({
              positionMs: audio.currentTime * 1000,
              maybeDurationMs:
                globalThis.Number.isFinite(audio.duration) && audio.duration > 0
                  ? Option.some(audio.duration * 1000)
                  : Option.none(),
            }),
          )
        const listeners: ReadonlyArray<readonly [string, () => void]> = [
          ['timeupdate', reportTime],
          ['loadedmetadata', reportTime],
          ['durationchange', reportTime],
          ['seeked', () => offer(Message.AudioSeeked())],
          ['playing', () => offer(Message.AudioStartedPlaying())],
          ['pause', () => offer(Message.AudioPaused())],
          ['ended', () => offer(Message.AudioEnded())],
          ['error', () => offer(Message.AudioFailed())],
        ]
        Array.forEach(listeners, ([event, listener]) =>
          audio.addEventListener(event, listener),
        )

        const mediaActions: Record<string, () => void> = {
          play: () => offer(Message.ClickedTogglePlay()),
          pause: () => offer(Message.ClickedTogglePlay()),
          nexttrack: () => offer(Message.MediaSessionRequestedNext()),
          previoustrack: () => offer(Message.MediaSessionRequestedPrevious()),
        }
        if ('mediaSession' in navigator) {
          Array.forEach(MEDIA_SESSION_ACTIONS, action =>
            navigator.mediaSession.setActionHandler(
              action,
              mediaActions[action] ?? null,
            ),
          )
        }
        return listeners
      }),
      listeners =>
        Effect.sync(() => {
          Array.forEach(listeners, ([event, listener]) =>
            audio.removeEventListener(event, listener),
          )
          if ('mediaSession' in navigator) {
            Array.forEach(MEDIA_SESSION_ACTIONS, action =>
              navigator.mediaSession.setActionHandler(action, null),
            )
          }
        }),
    ).pipe(Effect.flatMap(() => Effect.never)),
  )

// VIEW

const transportKey = (
  label: string,
  glyph: string,
  message: Message,
  isDisabled: boolean,
  h: HtmlBuilder<Message>,
): Html =>
  h.button(
    [
      h.Type('button'),
      h.Class('key size-11 px-0 text-base'),
      h.AriaLabel(label),
      h.Disabled(isDisabled),
      h.OnClick(message),
    ],
    [glyph],
  )

const progressRatio = (model: Model): number =>
  model.durationMs > 0
    ? Math.min(1, Math.max(0, shownPositionMs(model) / model.durationMs))
    : 0

const statusLine = (model: Model, track: Track): string =>
  Playback.match(model.playback, {
    Failed: ({ reason }) => reason,
    Loading: () => `${track.detail} · loading`,
    Stopped: () => track.detail,
    Playing: () => track.detail,
    Paused: () => track.detail,
  })

export const view = Submodel.defineView<Model, Message>((model, h): Html =>
  Option.match(currentTrack(model), {
    onNone: () => h.empty,
    onSome: track => {
      const isPlaying =
        model.playback._tag === 'Playing' || model.playback._tag === 'Loading'
      return h.section(
        [
          h.AriaLabel('Player'),
          h.Class(
            'fixed inset-x-0 bottom-0 z-30 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2',
          ),
        ],
        [
          h.div(
            [h.Class('panel mx-auto max-w-3xl px-2.5 pt-2.5 pb-1')],
            [
              h.div(
                [h.Class('flex items-center gap-2 sm:gap-3')],
                [
                  h.div(
                    [h.Class('flex shrink-0 gap-1.5')],
                    [
                      transportKey(
                        'Previous',
                        '⏮',
                        Message.ClickedPrevious(),
                        false,
                        h,
                      ),
                      h.button(
                        [
                          h.Type('button'),
                          h.Class('key key-signal size-11 px-0 text-base'),
                          h.AriaLabel(isPlaying ? 'Pause' : 'Play'),
                          h.OnClick(Message.ClickedTogglePlay()),
                        ],
                        [isPlaying ? '❚❚' : '▶'],
                      ),
                      transportKey(
                        'Next',
                        '⏭',
                        Message.ClickedNext(),
                        !hasNext(model),
                        h,
                      ),
                    ],
                  ),
                  h.div(
                    [h.Class('lcd min-w-0 flex-1 px-3 py-1.5')],
                    [
                      h.p(
                        [h.Class('truncate text-sm text-lcd-ink')],
                        [track.title],
                      ),
                      h.p(
                        [
                          h.Class(
                            'truncate text-[10px] uppercase tracking-widest text-signal',
                          ),
                        ],
                        [statusLine(model, track)],
                      ),
                    ],
                  ),
                  h.button(
                    [
                      h.Type('button'),
                      h.Class('key size-11 shrink-0 px-0'),
                      h.AriaLabel('Close player'),
                      h.OnClick(Message.ClickedClose()),
                    ],
                    ['✕'],
                  ),
                ],
              ),
              h.div(
                [h.Class('flex items-center gap-3 px-1')],
                [
                  h.span(
                    [
                      h.Class(
                        'w-10 shrink-0 font-mono text-[11px] text-ink-soft',
                      ),
                    ],
                    [formatDuration(shownPositionMs(model))],
                  ),
                  h.input([
                    h.Type('range'),
                    h.AriaLabel('Seek'),
                    h.AriaValuetext(
                      `${formatDuration(shownPositionMs(model))} of ${formatDuration(model.durationMs)}`,
                    ),
                    h.Min('0'),
                    h.Max(`${SEEK_SCALE}`),
                    h.Step('1'),
                    h.Value(`${Math.round(progressRatio(model) * SEEK_SCALE)}`),
                    h.Disabled(model.durationMs <= 0),
                    h.Style({ '--progress': `${progressRatio(model) * 100}%` }),
                    h.OnInput(value => Message.ChangedSeekPosition({ value })),
                    h.OnChange(value =>
                      Message.CommittedSeekPosition({ value }),
                    ),
                    h.Class('scrubber min-w-0 flex-1'),
                  ]),
                  h.span(
                    [
                      h.Class(
                        'w-10 shrink-0 text-right font-mono text-[11px] text-ink-soft',
                      ),
                    ],
                    [formatDuration(model.durationMs)],
                  ),
                ],
              ),
            ],
          ),
        ],
      )
    },
  }),
)

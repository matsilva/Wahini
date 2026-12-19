import {
  Array,
  Clock,
  Duration,
  Effect,
  Option,
  Order,
  Schema,
  Stream,
  String,
} from 'effect'
import {
  AsyncData,
  Command,
  ManagedResource,
  Submodel,
  type Update,
} from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import { describeFailure, uploadTake, withApi } from './api'
import { captureRouter } from './route'
import {
  DEFAULT_COUNT_IN_SECONDS,
  RecorderSettings,
  SongId,
  type SongWithTakes,
  formatDuration,
} from './shared/domain'
import * as Stash from './stash'
import { StashedTake } from './stash'
import { asyncView } from './ui'

// DOMAIN

interface MicRecorder {
  readonly stream: MediaStream
  readonly recorder: MediaRecorder
  readonly context: AudioContext
  readonly analyser: AnalyserNode
  readonly samples: Uint8Array<ArrayBuffer>
  readonly chunks: Array<Blob>
}

export const Microphone = ManagedResource.tag<MicRecorder>()('Microphone')
export type MicrophoneService = ManagedResource.ServiceOf<typeof Microphone>

export const SongChoice = Schema.Struct({
  songId: SongId,
  title: Schema.String,
  takeCount: Schema.Number,
})
export type SongChoice = typeof SongChoice.Type

export const SongChoicesData = AsyncData.Schema(
  Schema.Array(SongChoice),
  Schema.String,
)

export const SaveTarget = defineTaggedUnion({
  NewSong: { title: Schema.String },
  ExistingSong: { songId: SongId, title: Schema.String },
})
export type SaveTarget = typeof SaveTarget.Type

export const SaveStep = defineTaggedUnion({
  Choosing: {},
  NamingSong: { title: Schema.String },
  PickingSong: { query: Schema.String },
  Confirming: { songId: SongId, title: Schema.String },
  Saving: { target: SaveTarget },
  Failed: { target: SaveTarget, reason: Schema.String },
})
export type SaveStep = typeof SaveStep.Type

export const Deck = defineTaggedUnion({
  Ready: {},
  Arming: {},
  CountingIn: { remainingSeconds: Schema.Number },
  Recording: { accumulatedMs: Schema.Number, segmentStartedAt: Schema.Number },
  Paused: { accumulatedMs: Schema.Number },
  Stopping: { accumulatedMs: Schema.Number },
  Captured: { take: StashedTake, step: SaveStep },
  MicBlocked: { reason: Schema.String },
})
export type Deck = typeof Deck.Type

// MODEL

export const Model = Schema.Struct({
  deck: Deck,
  clockMs: Schema.Number,
  level: Schema.Number,
  countInSeconds: Schema.Number,
  maybePresetSongId: Schema.Option(SongId),
  songs: SongChoicesData.schema,
  stashed: Schema.Array(StashedTake),
  maybePendingDiscardId: Schema.Option(Schema.String),
  maybeNotice: Schema.Option(Schema.String),
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  ClickedRecord: {},
  ClickedRecordForSong: { songId: SongId },
  ClickedSaveToSong: { songId: SongId, title: Schema.String },
  ClickedPause: {},
  ClickedStop: {},
  ClickedCancelCountIn: {},
  ClickedDiscard: { id: Schema.String },
  ClickedKeepTake: {},
  ClickedConfirmDiscard: {},
  ClickedNewSong: {},
  ChangedNewSongTitle: { value: Schema.String },
  SubmittedNewSong: {},
  ClickedAddToSong: {},
  ChangedSongQuery: { value: Schema.String },
  SelectedSong: { songId: SongId, title: Schema.String },
  ClickedConfirmAttach: {},
  ClickedBack: {},
  ClickedRetrySave: {},
  ClickedRecoverStashed: { id: Schema.String },
  ClickedDismissNotice: {},
  FailedAcquireMicrophone: { reason: Schema.String },
  CompletedStartRecording: { atMs: Schema.Number },
  CompletedPauseRecording: { atMs: Schema.Number },
  CompletedResumeRecording: { atMs: Schema.Number },
  CompletedStopRecording: { take: StashedTake },
  FailedStopRecording: { reason: Schema.String },
  Ticked: { nowMs: Schema.Number, level: Schema.Number },
  TickedCountIn: {},
  CompletedStashTake: {},
  FailedStashTake: { reason: Schema.String },
  SucceededLoadStash: { takes: Schema.Array(StashedTake) },
  FailedLoadStash: {},
  CompletedDropStashedTake: {},
  SucceededLoadSongs: { songs: Schema.Array(SongChoice) },
  FailedLoadSongs: { reason: Schema.String },
  SucceededUploadTake: { songId: SongId, stashId: Schema.String },
  FailedUploadTake: { reason: Schema.String },
  SucceededLoadRecorderSettings: { settings: RecorderSettings },
  FailedLoadRecorderSettings: {},
})
export type Message = typeof Message.Type

export const OutMessage = defineMessageUnion({
  SavedTake: { songId: SongId },
})
export type OutMessage = typeof OutMessage.Type

// INIT

export const initModel = (): Model => ({
  deck: Deck.Ready(),
  clockMs: 0,
  level: 0,
  countInSeconds: DEFAULT_COUNT_IN_SECONDS,
  maybePresetSongId: Option.none(),
  songs: SongChoicesData.Idle(),
  stashed: [],
  maybePendingDiscardId: Option.none(),
  maybeNotice: Option.none(),
})

// COMMAND

const preferredMimeType = (): string =>
  Option.getOrElse(
    Array.findFirst(
      ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'],
      type => MediaRecorder.isTypeSupported(type),
    ),
    () => '',
  )

const acquireMicrophone = () =>
  Effect.tryPromise({
    try: async (): Promise<MicRecorder> => {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      })
      const mimeType = preferredMimeType()
      const recorder = new MediaRecorder(stream, {
        ...(mimeType === '' ? {} : { mimeType }),
        audioBitsPerSecond: 160_000,
      })
      const context = new AudioContext()
      const analyser = context.createAnalyser()
      analyser.fftSize = 1024
      context.createMediaStreamSource(stream).connect(analyser)
      const chunks: Array<Blob> = []
      recorder.addEventListener('dataavailable', event => {
        if (event.data.size > 0) {
          chunks.push(event.data)
        }
      })
      return {
        stream,
        recorder,
        context,
        analyser,
        samples: new Uint8Array(analyser.fftSize),
        chunks,
      }
    },
    catch: error =>
      error instanceof Error && error.name === 'NotAllowedError'
        ? 'Microphone access was blocked. Allow it in your browser settings.'
        : 'No microphone is available.',
  })

const releaseMicrophone = (mic: MicRecorder) =>
  Effect.sync(() => {
    if (mic.recorder.state !== 'inactive') {
      mic.recorder.stop()
    }
    mic.stream.getTracks().forEach(track => track.stop())
    void mic.context.close()
  })

const RECORDER_TIMESLICE_MS = 1000

export const StartRecording = Command.define('StartRecording', {
  messages: [Message.CompletedStartRecording, Message.FailedAcquireMicrophone],
  execute: Microphone.get.pipe(
    Effect.flatMap(mic =>
      Effect.sync(() => {
        mic.chunks.length = 0
        mic.recorder.start(RECORDER_TIMESLICE_MS)
      }),
    ),
    Effect.andThen(Clock.currentTimeMillis),
    Effect.map(atMs => Message.CompletedStartRecording({ atMs })),
    Effect.catch(() =>
      Effect.succeed(
        Message.FailedAcquireMicrophone({
          reason: 'Recording could not start.',
        }),
      ),
    ),
  ),
})

export const PauseRecording = Command.define('PauseRecording', {
  messages: [Message.CompletedPauseRecording],
  execute: Microphone.get.pipe(
    Effect.flatMap(mic => Effect.sync(() => mic.recorder.pause())),
    Effect.ignore,
    Effect.andThen(Clock.currentTimeMillis),
    Effect.map(atMs => Message.CompletedPauseRecording({ atMs })),
  ),
})

export const ResumeRecording = Command.define('ResumeRecording', {
  messages: [Message.CompletedResumeRecording],
  execute: Microphone.get.pipe(
    Effect.flatMap(mic => Effect.sync(() => mic.recorder.resume())),
    Effect.ignore,
    Effect.andThen(Clock.currentTimeMillis),
    Effect.map(atMs => Message.CompletedResumeRecording({ atMs })),
  ),
})

export const StopRecording = Command.define('StopRecording', {
  args: { durationMs: Schema.Number },
  messages: [Message.CompletedStopRecording, Message.FailedStopRecording],
  execute: ({ durationMs }) =>
    Microphone.get.pipe(
      Effect.flatMap(mic =>
        Effect.callback<Blob>(resume => {
          const handleStop = () => {
            resume(
              Effect.succeed(
                new Blob(mic.chunks, {
                  type: mic.recorder.mimeType || 'audio/webm',
                }),
              ),
            )
          }
          mic.recorder.addEventListener('stop', handleStop, { once: true })
          mic.recorder.stop()
          return Effect.sync(() =>
            mic.recorder.removeEventListener('stop', handleStop),
          )
        }),
      ),
      Effect.flatMap(audio =>
        Effect.all({
          id: Effect.sync(() => crypto.randomUUID()),
          capturedAt: Clock.currentTimeMillis,
        }).pipe(
          Effect.map(({ id, capturedAt }) =>
            Message.CompletedStopRecording({
              take: { id, audio, durationMs, capturedAt },
            }),
          ),
        ),
      ),
      Effect.timeout(Duration.seconds(10)),
      Effect.catch(() =>
        Effect.succeed(
          Message.FailedStopRecording({
            reason: 'The recording could not be saved.',
          }),
        ),
      ),
    ),
})

export const StashTake = Command.define('StashTake', {
  args: { take: StashedTake },
  messages: [Message.CompletedStashTake, Message.FailedStashTake],
  execute: ({ take }) =>
    Stash.putTake(take).pipe(
      Effect.as(Message.CompletedStashTake()),
      Effect.catch(() =>
        Effect.succeed(
          Message.FailedStashTake({
            reason:
              'This device could not keep a backup of the take. Save it now.',
          }),
        ),
      ),
    ),
})

export const DropStashedTake = Command.define('DropStashedTake', {
  args: { id: Schema.String },
  messages: [Message.CompletedDropStashedTake],
  execute: ({ id }) =>
    Stash.deleteTake(id).pipe(
      Effect.ignore,
      Effect.as(Message.CompletedDropStashedTake()),
    ),
})

export const LoadStash = Command.define('LoadStash', {
  messages: [Message.SucceededLoadStash, Message.FailedLoadStash],
  execute: Stash.listTakes.pipe(
    Effect.map(takes => Message.SucceededLoadStash({ takes })),
    Effect.orElseSucceed(() => Message.FailedLoadStash()),
  ),
})

const toSongChoice = ({ song, takes }: SongWithTakes): SongChoice => ({
  songId: song.id,
  title: song.title,
  takeCount: takes.length,
})

export const LoadSongs = Command.define('LoadSongs', {
  messages: [Message.SucceededLoadSongs, Message.FailedLoadSongs],
  execute: withApi(client => client.studio.library()).pipe(
    Effect.map(library =>
      Message.SucceededLoadSongs({
        songs: Array.map(library.songs, toSongChoice),
      }),
    ),
    Effect.catch(error =>
      Effect.succeed(
        Message.FailedLoadSongs({ reason: describeFailure(error) }),
      ),
    ),
  ),
})

export const UploadCapturedTake = Command.define('UploadCapturedTake', {
  args: { take: StashedTake, target: SaveTarget },
  messages: [Message.SucceededUploadTake, Message.FailedUploadTake],
  execute: ({ take, target }) =>
    uploadTake({
      audio: take.audio,
      source: 'Recording',
      maybeDurationMs: Option.some(take.durationMs),
      target: SaveTarget.match(target, {
        NewSong: ({ title }) => ({ _tag: 'NewSong' as const, title }),
        ExistingSong: ({ songId }) => ({
          _tag: 'ExistingSong' as const,
          songId,
        }),
      }),
    }).pipe(
      Effect.map(uploaded =>
        Message.SucceededUploadTake({
          songId: uploaded.song.id,
          stashId: take.id,
        }),
      ),
      Effect.catch(error =>
        Effect.succeed(
          Message.FailedUploadTake({ reason: describeFailure(error) }),
        ),
      ),
    ),
})

export const LoadRecorderSettings = Command.define('LoadRecorderSettings', {
  messages: [
    Message.SucceededLoadRecorderSettings,
    Message.FailedLoadRecorderSettings,
  ],
  execute: withApi(client => client.studio.recorderSettings()).pipe(
    Effect.map(settings => Message.SucceededLoadRecorderSettings({ settings })),
    Effect.orElseSucceed(() => Message.FailedLoadRecorderSettings()),
  ),
})

// UPDATE

export type UpdateReturn = Update.ReturnWithOutMessage<
  Model,
  Message,
  OutMessage,
  MicrophoneService
>

const withDeck = (model: Model, deck: Deck): Model =>
  modifyFields(model, { deck: () => deck })

const withStep = (model: Model, step: SaveStep): Model =>
  Deck.match(model.deck, {
    Captured: ({ take }) => withDeck(model, Deck.Captured({ take, step })),
    Ready: () => model,
    Arming: () => model,
    CountingIn: () => model,
    Recording: () => model,
    Paused: () => model,
    Stopping: () => model,
    MicBlocked: () => model,
  })

const elapsedMs = (model: Model): number =>
  Deck.match(model.deck, {
    Recording: ({ accumulatedMs, segmentStartedAt }) =>
      accumulatedMs + Math.max(0, model.clockMs - segmentStartedAt),
    Paused: ({ accumulatedMs }) => accumulatedMs,
    Stopping: ({ accumulatedMs }) => accumulatedMs,
    Captured: ({ take }) => take.durationMs,
    Ready: () => 0,
    Arming: () => 0,
    CountingIn: () => 0,
    MicBlocked: () => 0,
  })

const findSongTitle = (model: Model, songId: SongId): Option.Option<string> =>
  Option.flatMap(AsyncData.getData(model.songs), songs =>
    Option.map(
      Array.findFirst(songs, song => song.songId === songId),
      song => song.title,
    ),
  )

const stepAfterCapture = (model: Model): SaveStep =>
  Option.match(model.maybePresetSongId, {
    onNone: () => SaveStep.Choosing(),
    onSome: songId =>
      Option.match(findSongTitle(model, songId), {
        onNone: () => SaveStep.Choosing(),
        onSome: title => SaveStep.Confirming({ songId, title }),
      }),
  })

const ensureSongsLoaded = (model: Model) =>
  AsyncData.isSuccess(model.songs) || AsyncData.isPending(model.songs)
    ? { model, commands: [] as const }
    : {
        model: modifyFields(model, { songs: () => SongChoicesData.Loading() }),
        commands: [LoadSongs()] as const,
      }

// NOTE: A take that is uploading cannot be discarded: the upload would still
// land on the server after the device copy is gone.
const canDiscard = (model: Model, id: string): boolean =>
  Deck.match(model.deck, {
    Captured: ({ take, step }) => take.id === id && step._tag !== 'Saving',
    Ready: () => Array.some(model.stashed, take => take.id === id),
    MicBlocked: () => Array.some(model.stashed, take => take.id === id),
    Arming: () => false,
    CountingIn: () => false,
    Recording: () => false,
    Paused: () => false,
    Stopping: () => false,
  })

const isPendingDiscard = (model: Model, id: string): boolean =>
  Option.exists(model.maybePendingDiscardId, pendingId => pendingId === id)

export const informRouteEntered = (
  model: Model,
  maybeSongId: Option.Option<SongId>,
): UpdateReturn => ({
  model: modifyFields(model, {
    maybePresetSongId: () => maybeSongId,
    maybePendingDiscardId: () => Option.none(),
    songs: () =>
      AsyncData.isSuccess(model.songs)
        ? model.songs
        : SongChoicesData.Loading(),
  }),
  commands: [LoadSongs(), LoadStash()],
})

const startSave = (
  model: Model,
  take: StashedTake,
  target: SaveTarget,
): UpdateReturn => ({
  model: withDeck(
    model,
    Deck.Captured({ take, step: SaveStep.Saving({ target }) }),
  ),
  commands: [UploadCapturedTake({ take, target })],
})

const defaultIdeaTitle = (capturedAt: number): string =>
  `Idea ${new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(capturedAt)}`

// NOTE: The root owns the microphone's lifecycle callbacks and informs the
// deck through these, rather than constructing deck Messages itself.
export const informMicrophoneAcquired = (model: Model): UpdateReturn => {
  if (model.deck._tag !== 'Arming') {
    return { model }
  }
  return model.countInSeconds > 0
    ? {
        model: withDeck(
          model,
          Deck.CountingIn({ remainingSeconds: model.countInSeconds }),
        ),
      }
    : { model, commands: [StartRecording()] }
}

export const informMicrophoneReleased = (model: Model): UpdateReturn => ({
  model: modifyFields(model, { level: () => 0 }),
})

export const informArtistSignedIn = (model: Model): UpdateReturn => ({
  model,
  commands: [LoadRecorderSettings()],
})

export const informRecorderSettingsSaved = (
  model: Model,
  settings: RecorderSettings,
): UpdateReturn => ({
  model: modifyFields(model, {
    countInSeconds: () => settings.countInSeconds,
  }),
})

const isStarting = (model: Model): boolean =>
  model.deck._tag === 'Arming' || model.deck._tag === 'CountingIn'

export const informMicrophoneFailed = (
  model: Model,
  reason: string,
): UpdateReturn => update(model, Message.FailedAcquireMicrophone({ reason }))

export const update = (model: Model, message: Message): UpdateReturn =>
  Message.match<UpdateReturn>(message, {
    ClickedRecord: () =>
      Deck.match<UpdateReturn>(model.deck, {
        Ready: () => ({
          model: modifyFields(withDeck(model, Deck.Arming()), {
            level: () => 0,
            maybePendingDiscardId: () => Option.none(),
            maybeNotice: () => Option.none(),
          }),
        }),
        MicBlocked: () => ({ model: withDeck(model, Deck.Arming()) }),
        Paused: () => ({ model, commands: [ResumeRecording()] }),
        Recording: () => ({ model, commands: [PauseRecording()] }),
        Arming: () => ({ model }),
        CountingIn: () => ({ model }),
        Stopping: () => ({ model }),
        Captured: () => ({ model }),
      }),

    ClickedRecordForSong: ({ songId }) =>
      model.deck._tag === 'Ready' || model.deck._tag === 'MicBlocked'
        ? update(
            modifyFields(model, {
              maybePresetSongId: () => Option.some(songId),
            }),
            Message.ClickedRecord(),
          )
        : { model },

    ClickedSaveToSong: ({ songId, title }) =>
      Deck.match<UpdateReturn>(model.deck, {
        Captured: ({ take, step }) =>
          step._tag === 'Saving'
            ? { model }
            : startSave(
                modifyFields(model, {
                  maybePendingDiscardId: () => Option.none(),
                }),
                take,
                SaveTarget.ExistingSong({ songId, title }),
              ),
        Ready: () => ({ model }),
        Arming: () => ({ model }),
        CountingIn: () => ({ model }),
        Recording: () => ({ model }),
        Paused: () => ({ model }),
        Stopping: () => ({ model }),
        MicBlocked: () => ({ model }),
      }),

    ClickedPause: () =>
      Deck.match<UpdateReturn>(model.deck, {
        Recording: () => ({ model, commands: [PauseRecording()] }),
        Paused: () => ({ model, commands: [ResumeRecording()] }),
        Ready: () => ({ model }),
        Arming: () => ({ model }),
        CountingIn: () => ({ model }),
        Stopping: () => ({ model }),
        Captured: () => ({ model }),
        MicBlocked: () => ({ model }),
      }),

    ClickedStop: () => {
      if (model.deck._tag !== 'Recording' && model.deck._tag !== 'Paused') {
        return { model }
      }
      const accumulatedMs = elapsedMs(model)
      return {
        model: withDeck(model, Deck.Stopping({ accumulatedMs })),
        commands: [StopRecording({ durationMs: accumulatedMs })],
      }
    },

    ClickedCancelCountIn: () =>
      model.deck._tag === 'CountingIn'
        ? {
            model: modifyFields(withDeck(model, Deck.Ready()), {
              level: () => 0,
            }),
          }
        : { model },

    TickedCountIn: () => {
      if (model.deck._tag !== 'CountingIn' || model.deck.remainingSeconds < 1) {
        return { model }
      }
      const remainingSeconds = model.deck.remainingSeconds - 1
      const counted = withDeck(model, Deck.CountingIn({ remainingSeconds }))
      return remainingSeconds === 0
        ? { model: counted, commands: [StartRecording()] }
        : { model: counted }
    },

    ClickedDiscard: ({ id }) =>
      canDiscard(model, id)
        ? {
            model: modifyFields(model, {
              maybePendingDiscardId: () => Option.some(id),
            }),
          }
        : { model },

    ClickedKeepTake: () => ({
      model: modifyFields(model, {
        maybePendingDiscardId: () => Option.none(),
      }),
    }),

    ClickedConfirmDiscard: () =>
      Option.match(
        Option.filter(model.maybePendingDiscardId, id => canDiscard(model, id)),
        {
          onNone: () => ({
            model: modifyFields(model, {
              maybePendingDiscardId: () => Option.none(),
            }),
          }),
          onSome: id => ({
            model: modifyFields(model, {
              deck: () =>
                model.deck._tag === 'Captured' ? Deck.Ready() : model.deck,
              stashed: () =>
                Array.filter(model.stashed, stashed => stashed.id !== id),
              maybePendingDiscardId: () => Option.none(),
            }),
            commands: [DropStashedTake({ id })],
          }),
        },
      ),

    ClickedNewSong: () =>
      Deck.match<UpdateReturn>(model.deck, {
        Captured: ({ take }) => ({
          model: withStep(
            model,
            SaveStep.NamingSong({ title: defaultIdeaTitle(take.capturedAt) }),
          ),
        }),
        Ready: () => ({ model }),
        Arming: () => ({ model }),
        CountingIn: () => ({ model }),
        Recording: () => ({ model }),
        Paused: () => ({ model }),
        Stopping: () => ({ model }),
        MicBlocked: () => ({ model }),
      }),

    ChangedNewSongTitle: ({ value }) => ({
      model: withStep(model, SaveStep.NamingSong({ title: value })),
    }),

    SubmittedNewSong: () =>
      Deck.match<UpdateReturn>(model.deck, {
        Captured: ({ take, step }) =>
          step._tag === 'NamingSong'
            ? startSave(
                model,
                take,
                SaveTarget.NewSong({
                  title: String.isEmpty(String.trim(step.title))
                    ? defaultIdeaTitle(take.capturedAt)
                    : String.trim(step.title),
                }),
              )
            : { model },
        Ready: () => ({ model }),
        Arming: () => ({ model }),
        CountingIn: () => ({ model }),
        Recording: () => ({ model }),
        Paused: () => ({ model }),
        Stopping: () => ({ model }),
        MicBlocked: () => ({ model }),
      }),

    ClickedAddToSong: () => {
      const songsLoad = ensureSongsLoaded(model)
      return {
        model: withStep(songsLoad.model, SaveStep.PickingSong({ query: '' })),
        commands: songsLoad.commands,
      }
    },

    ChangedSongQuery: ({ value }) => ({
      model: withStep(model, SaveStep.PickingSong({ query: value })),
    }),

    SelectedSong: ({ songId, title }) => ({
      model: withStep(model, SaveStep.Confirming({ songId, title })),
    }),

    ClickedConfirmAttach: () =>
      Deck.match<UpdateReturn>(model.deck, {
        Captured: ({ take, step }) =>
          step._tag === 'Confirming'
            ? startSave(
                model,
                take,
                SaveTarget.ExistingSong({
                  songId: step.songId,
                  title: step.title,
                }),
              )
            : { model },
        Ready: () => ({ model }),
        Arming: () => ({ model }),
        CountingIn: () => ({ model }),
        Recording: () => ({ model }),
        Paused: () => ({ model }),
        Stopping: () => ({ model }),
        MicBlocked: () => ({ model }),
      }),

    ClickedBack: () => ({
      model: withStep(model, SaveStep.Choosing()),
    }),

    ClickedRetrySave: () =>
      Deck.match<UpdateReturn>(model.deck, {
        Captured: ({ take, step }) =>
          step._tag === 'Failed'
            ? startSave(model, take, step.target)
            : { model },
        Ready: () => ({ model }),
        Arming: () => ({ model }),
        CountingIn: () => ({ model }),
        Recording: () => ({ model }),
        Paused: () => ({ model }),
        Stopping: () => ({ model }),
        MicBlocked: () => ({ model }),
      }),

    ClickedRecoverStashed: ({ id }) =>
      model.deck._tag !== 'Ready' && model.deck._tag !== 'MicBlocked'
        ? { model }
        : Option.match(
            Array.findFirst(model.stashed, take => take.id === id),
            {
              onNone: () => ({ model }),
              onSome: take => {
                const songsLoad = ensureSongsLoaded(model)
                return {
                  model: modifyFields(
                    withDeck(
                      songsLoad.model,
                      Deck.Captured({ take, step: SaveStep.Choosing() }),
                    ),
                    { maybePendingDiscardId: () => Option.none() },
                  ),
                  commands: songsLoad.commands,
                }
              },
            },
          ),

    ClickedDismissNotice: () => ({
      model: modifyFields(model, {
        deck: () =>
          model.deck._tag === 'MicBlocked' ? Deck.Ready() : model.deck,
        maybeNotice: () => Option.none(),
      }),
    }),

    // NOTE: A count-in cancelled while the recorder was starting leaves the
    // deck Ready; the late result must not block or start it again.
    FailedAcquireMicrophone: ({ reason }) =>
      isStarting(model)
        ? { model: withDeck(model, Deck.MicBlocked({ reason })) }
        : { model },

    CompletedStartRecording: ({ atMs }) =>
      isStarting(model)
        ? {
            model: modifyFields(
              withDeck(
                model,
                Deck.Recording({ accumulatedMs: 0, segmentStartedAt: atMs }),
              ),
              { clockMs: () => atMs },
            ),
          }
        : { model },

    CompletedPauseRecording: ({ atMs }) =>
      model.deck._tag === 'Recording'
        ? {
            model: modifyFields(
              withDeck(
                model,
                Deck.Paused({
                  accumulatedMs:
                    model.deck.accumulatedMs +
                    Math.max(0, atMs - model.deck.segmentStartedAt),
                }),
              ),
              { level: () => 0 },
            ),
          }
        : { model },

    CompletedResumeRecording: ({ atMs }) =>
      model.deck._tag === 'Paused'
        ? {
            model: modifyFields(
              withDeck(
                model,
                Deck.Recording({
                  accumulatedMs: model.deck.accumulatedMs,
                  segmentStartedAt: atMs,
                }),
              ),
              { clockMs: () => atMs },
            ),
          }
        : { model },

    CompletedStopRecording: ({ take }) => ({
      model: modifyFields(
        withDeck(model, Deck.Captured({ take, step: stepAfterCapture(model) })),
        {
          level: () => 0,
          stashed: () => Array.append(model.stashed, take),
          maybePendingDiscardId: () => Option.none(),
        },
      ),
      commands: [StashTake({ take })],
    }),

    FailedStopRecording: ({ reason }) => ({
      model: modifyFields(withDeck(model, Deck.Ready()), {
        maybeNotice: () => Option.some(reason),
      }),
    }),

    Ticked: ({ nowMs, level }) => ({
      model: modifyFields(model, {
        clockMs: () => nowMs,
        level: () => level,
      }),
    }),

    CompletedStashTake: () => ({ model }),

    FailedStashTake: ({ reason }) => ({
      model: modifyFields(model, { maybeNotice: () => Option.some(reason) }),
    }),

    SucceededLoadStash: ({ takes }) => ({
      model: modifyFields(model, {
        stashed: () =>
          Deck.match(model.deck, {
            Captured: ({ take }) =>
              Array.some(takes, stashed => stashed.id === take.id)
                ? takes
                : Array.append(takes, take),
            Ready: () => takes,
            Arming: () => takes,
            CountingIn: () => takes,
            Recording: () => takes,
            Paused: () => takes,
            Stopping: () => takes,
            MicBlocked: () => takes,
          }),
      }),
    }),

    FailedLoadStash: () => ({ model }),

    CompletedDropStashedTake: () => ({ model }),

    SucceededLoadSongs: ({ songs }) => {
      const nextModel = modifyFields(model, {
        songs: () => SongChoicesData.Success({ data: songs }),
      })
      return Deck.match<UpdateReturn>(nextModel.deck, {
        Captured: ({ step }) =>
          step._tag === 'Choosing'
            ? { model: withStep(nextModel, stepAfterCapture(nextModel)) }
            : { model: nextModel },
        Ready: () => ({ model: nextModel }),
        Arming: () => ({ model: nextModel }),
        CountingIn: () => ({ model: nextModel }),
        Recording: () => ({ model: nextModel }),
        Paused: () => ({ model: nextModel }),
        Stopping: () => ({ model: nextModel }),
        MicBlocked: () => ({ model: nextModel }),
      })
    },

    FailedLoadSongs: ({ reason }) => ({
      model: modifyFields(model, {
        songs: () => SongChoicesData.Failure({ error: reason }),
      }),
    }),

    SucceededUploadTake: ({ songId, stashId }) => ({
      model: modifyFields(withDeck(model, Deck.Ready()), {
        stashed: () => Array.filter(model.stashed, take => take.id !== stashId),
        songs: () => SongChoicesData.Idle(),
        maybePresetSongId: () => Option.none(),
      }),
      commands: [DropStashedTake({ id: stashId })],
      outMessage: OutMessage.SavedTake({ songId }),
    }),

    FailedUploadTake: ({ reason }) =>
      Deck.match<UpdateReturn>(model.deck, {
        Captured: ({ take, step }) =>
          step._tag === 'Saving'
            ? {
                model: withDeck(
                  model,
                  Deck.Captured({
                    take,
                    step: SaveStep.Failed({ target: step.target, reason }),
                  }),
                ),
              }
            : { model },
        Ready: () => ({ model }),
        Arming: () => ({ model }),
        CountingIn: () => ({ model }),
        Recording: () => ({ model }),
        Paused: () => ({ model }),
        Stopping: () => ({ model }),
        MicBlocked: () => ({ model }),
      }),

    SucceededLoadRecorderSettings: ({ settings }) =>
      informRecorderSettingsSaved(model, settings),

    FailedLoadRecorderSettings: () => ({ model }),
  })

// MANAGED RESOURCE

export const needsMicrophone = (model: Model): boolean =>
  model.deck._tag === 'Arming' ||
  model.deck._tag === 'CountingIn' ||
  model.deck._tag === 'Recording' ||
  model.deck._tag === 'Paused' ||
  model.deck._tag === 'Stopping'

export const microphoneResource = {
  resource: Microphone,
  acquire: acquireMicrophone,
  release: releaseMicrophone,
}

// SUBSCRIPTION

const TICK_INTERVAL = Duration.millis(80)

const readLevel = (mic: MicRecorder): number => {
  mic.analyser.getByteTimeDomainData(mic.samples)
  const peak = mic.samples.reduce(
    (loudest, sample) => Math.max(loudest, Math.abs(sample - 128)),
    0,
  )
  return Math.min(1, peak / 128)
}

const COUNT_IN_BEAT = Duration.seconds(1)

export const isCountingIn = (model: Model): boolean =>
  model.deck._tag === 'CountingIn'

// NOTE: The level meter runs through the count-in too, so the artist can see
// the microphone hears them before the take starts.
export const isMetering = (model: Model): boolean =>
  model.deck._tag === 'Recording' || model.deck._tag === 'CountingIn'

export const streamCountInBeats = Stream.tick(COUNT_IN_BEAT).pipe(
  Stream.drop(1),
  Stream.map(() => Message.TickedCountIn()),
)

export const streamTicks = Stream.tick(TICK_INTERVAL).pipe(
  Stream.mapEffect(() =>
    Effect.all({
      nowMs: Clock.currentTimeMillis,
      level: Microphone.get.pipe(
        Effect.map(readLevel),
        Effect.orElseSucceed(() => 0),
      ),
    }),
  ),
  Stream.map(Message.Ticked),
)

// VIEW
// Device face (see AGENTS.md "Layout rules"). The recorder is for one-handed
// capture in the field: the display fills the top (state, time, level), and
// the transport sits at the bottom in thumb reach. Ready shows one button;
// pause and stop appear only while a take is rolling. After a take, the save
// choices sit right under the display, high enough to stay above a keyboard.

const LEVEL_BARS = 32

const levelMeterView = (
  level: number,
  isLive: boolean,
  h: HtmlBuilder<Message>,
): Html => {
  const litBars = Math.round(Math.sqrt(level) * LEVEL_BARS)
  return h.div(
    [h.Class('flex h-14 items-end gap-[3px]'), h.AriaHidden(true)],
    Array.makeBy(LEVEL_BARS, index => {
      const isLit = isLive && index < litBars
      const tone =
        index >= LEVEL_BARS - 4
          ? 'bg-signal'
          : index >= LEVEL_BARS - 10
            ? 'bg-lcd-ink'
            : 'bg-go'
      return h.span([
        h.Class(`w-full rounded-[1px] ${isLit ? tone : 'bg-lcd-dim/25'}`),
        h.Style({ height: `${20 + (index / LEVEL_BARS) * 80}%` }),
      ])
    }),
  )
}

const statusWord = (deck: Deck): string =>
  Deck.match(deck, {
    Ready: () => 'Ready',
    Arming: () => 'Arming',
    CountingIn: () => 'Count-in',
    Recording: () => '● Rec',
    Paused: () => 'Paused',
    Stopping: () => 'Saving',
    Captured: () => 'Not saved',
    MicBlocked: () => 'No mic',
  })

const targetLine = (model: Model): string =>
  Option.match(model.maybePresetSongId, {
    onNone: () => '→ New idea',
    onSome: songId =>
      `→ ${Option.getOrElse(findSongTitle(model, songId), () => 'Song')}`,
  })

// NOTE: Once a take is captured, the display's corner is always its discard
// key, whatever save step is showing below, so a take can be thrown away from
// every path into the recorder.
const displayCornerView = (model: Model, h: HtmlBuilder<Message>): Html =>
  Deck.match(model.deck, {
    Captured: ({ take, step }) =>
      step._tag === 'Saving'
        ? h.empty
        : h.button(
            [
              h.Type('button'),
              h.Class(
                'shrink-0 rounded-md border border-signal/50 px-2 py-1 text-signal hover:bg-signal/15',
              ),
              h.AriaLabel('Discard this take'),
              h.OnClick(Message.ClickedDiscard({ id: take.id })),
            ],
            ['✕ Discard'],
          ),
    Ready: () => targetLineView(model, h),
    Arming: () => targetLineView(model, h),
    CountingIn: () => targetLineView(model, h),
    Recording: () => targetLineView(model, h),
    Paused: () => targetLineView(model, h),
    Stopping: () => targetLineView(model, h),
    MicBlocked: () => targetLineView(model, h),
  })

const targetLineView = (model: Model, h: HtmlBuilder<Message>): Html =>
  h.span([h.Class('min-w-0 truncate text-lcd-dim')], [targetLine(model)])

const hintLine = (model: Model): string =>
  Deck.match(model.deck, {
    Ready: () => 'Tap to record',
    Arming: () => 'Opening the microphone…',
    CountingIn: () => 'Get ready · tap ✕ to cancel',
    Recording: () => 'Tap ■ to finish',
    Paused: () => 'Tap ● to keep recording',
    Stopping: () => 'Finishing the take…',
    Captured: ({ step }) =>
      SaveStep.match(step, {
        Choosing: () => 'Keep it: new song, or add it to one',
        NamingSong: () => 'Name the new song',
        PickingSong: () => 'Pick a song',
        Confirming: ({ title }) => `Add to ${title}?`,
        Saving: () => 'Uploading…',
        Failed: () => 'Kept on this device until it uploads',
      }),
    MicBlocked: () => 'Allow the microphone, then tap record',
  })

const displayTime = (model: Model): string =>
  model.deck._tag === 'CountingIn'
    ? `${model.deck.remainingSeconds}`
    : formatDuration(elapsedMs(model))

const screenView = (
  model: Model,
  isCompact: boolean,
  h: HtmlBuilder<Message>,
): Html => {
  const isLive = model.deck._tag === 'Recording'
  const isCounting = isCountingIn(model)
  const unsavedCount = model.stashed.length
  return h.section(
    [
      h.Class(
        `lcd flex flex-col gap-4 p-4 ${isCompact ? '' : 'min-h-64 flex-1'}`,
      ),
      h.AriaLabel('Recorder display'),
    ],
    [
      h.div(
        [
          h.Class(
            'flex items-center justify-between gap-4 text-[11px] uppercase tracking-[0.2em]',
          ),
        ],
        [
          h.span(
            [h.Class(isLive || isCounting ? 'text-signal' : 'text-lcd-dim')],
            [statusWord(model.deck)],
          ),
          displayCornerView(model, h),
        ],
      ),
      h.div(
        [
          h.Class(
            `flex flex-col justify-center gap-1 ${isCompact ? '' : 'flex-1'}`,
          ),
        ],
        [
          h.p(
            [
              h.Class(
                `font-light tabular-nums tracking-tight ${isCounting ? 'text-signal' : 'text-lcd-ink'} ${isCompact ? 'text-5xl' : 'text-7xl sm:text-8xl'}`,
              ),
              h.AriaLive('polite'),
            ],
            [displayTime(model)],
          ),
          isCompact
            ? h.empty
            : h.p(
                [
                  h.Class(
                    'text-[11px] uppercase tracking-[0.2em] text-lcd-dim',
                  ),
                ],
                [hintLine(model)],
              ),
        ],
      ),
      isCompact ? h.empty : levelMeterView(model.level, isMetering(model), h),
      unsavedCount > 0 && model.deck._tag === 'Ready'
        ? h.p(
            [h.Class('text-[11px] uppercase tracking-[0.2em] text-signal')],
            [`${unsavedCount} unsaved on this device ↓`],
          )
        : h.empty,
    ],
  )
}

const sideKey = (
  isShown: boolean,
  message: Message,
  label: string,
  glyph: Html,
  h: HtmlBuilder<Message>,
): Html =>
  isShown
    ? h.button(
        [
          h.Type('button'),
          h.Class('key size-16 px-0 text-lg'),
          h.AriaLabel(label),
          h.OnClick(message),
        ],
        [glyph],
      )
    : h.span([h.Class('size-16'), h.AriaHidden(true)])

const controlsView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const isRolling =
    model.deck._tag === 'Recording' || model.deck._tag === 'Paused'
  const centerLabel = Deck.match(model.deck, {
    Ready: () => 'Record',
    Arming: () => 'Arming microphone',
    CountingIn: () => 'Cancel count-in',
    Recording: () => 'Stop and keep this take',
    Paused: () => 'Stop and keep this take',
    Stopping: () => 'Saving',
    Captured: () => 'Record',
    MicBlocked: () => 'Try microphone again',
  })
  return h.div(
    [
      h.Class(
        'grid grid-cols-[1fr_auto_1fr] items-center gap-6 px-4 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))]',
      ),
    ],
    [
      h.div(
        [h.Class('justify-self-start')],
        [
          sideKey(
            isRolling,
            Message.ClickedPause(),
            model.deck._tag === 'Paused' ? 'Resume' : 'Pause',
            model.deck._tag === 'Paused'
              ? h.span([
                  h.Class('size-4 rounded-full bg-signal'),
                  h.AriaHidden(true),
                ])
              : h.span(
                  [h.Class('flex gap-1.5'), h.AriaHidden(true)],
                  [
                    h.span([h.Class('h-5 w-1.5 rounded-sm bg-ink')]),
                    h.span([h.Class('h-5 w-1.5 rounded-sm bg-ink')]),
                  ],
                ),
            h,
          ),
        ],
      ),
      // One big button: record when idle, stop while rolling. Pause is the
      // smaller key beside it, so the common path is tap, sing, tap.
      h.button(
        [
          h.Type('button'),
          h.Class(
            'rec-button flex items-center justify-center justify-self-center',
          ),
          h.AriaLabel(centerLabel),
          h.DataAttribute(
            'live',
            model.deck._tag === 'Recording' ? 'true' : 'false',
          ),
          h.Disabled(
            model.deck._tag === 'Arming' || model.deck._tag === 'Stopping',
          ),
          h.OnClick(
            isRolling
              ? Message.ClickedStop()
              : model.deck._tag === 'CountingIn'
                ? Message.ClickedCancelCountIn()
                : Message.ClickedRecord(),
          ),
        ],
        [
          model.deck._tag === 'CountingIn'
            ? h.span(
                [
                  h.Class('text-3xl leading-none text-white'),
                  h.AriaHidden(true),
                ],
                ['✕'],
              )
            : isRolling
              ? h.span([
                  h.Class('size-9 rounded-md bg-white/95'),
                  h.AriaHidden(true),
                ])
              : h.empty,
        ],
      ),
      h.div([h.Class('justify-self-end')], [h.span([h.Class('size-16')])]),
    ],
  )
}

const songPickerView = (
  model: Model,
  query: string,
  h: HtmlBuilder<Message>,
): Html => {
  const lowerQuery = query.toLowerCase()
  const listView = (songs: ReadonlyArray<SongChoice>) => {
    const matches = Array.filter(songs, song =>
      song.title.toLowerCase().includes(lowerQuery),
    )
    return Array.match(matches, {
      onEmpty: () =>
        h.p([h.Class('label py-6 text-center')], ['No songs match']),
      onNonEmpty: songsFound =>
        h.ul(
          [h.Class('divide-y divide-alu-dark')],
          Array.map(songsFound, song =>
            h.keyed('li')(
              song.songId,
              [],
              [
                h.button(
                  [
                    h.Type('button'),
                    h.Class(
                      'flex w-full items-center justify-between gap-3 px-1 py-3.5 text-left hover:text-signal',
                    ),
                    h.OnClick(
                      Message.SelectedSong({
                        songId: song.songId,
                        title: song.title,
                      }),
                    ),
                  ],
                  [
                    h.span([h.Class('truncate font-medium')], [song.title]),
                    h.span(
                      [h.Class('label shrink-0')],
                      [
                        `${song.takeCount} ${song.takeCount === 1 ? 'take' : 'takes'}`,
                      ],
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
    })
  }
  // Full screen, like the lyrics editor: the search box stays at the top,
  // above the keyboard, and the list gets the rest.
  return h.div(
    [
      h.Class('fixed inset-0 z-50 flex flex-col bg-alu'),
      h.Role('dialog'),
      h.AriaLabel('Add this take to a song'),
    ],
    [
      h.div(
        [
          h.Class(
            'flex items-center gap-2 border-b border-alu-dark px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2',
          ),
        ],
        [
          h.button(
            [
              h.Type('button'),
              h.Class('key h-10 min-h-0 px-3 text-xs'),
              h.AriaLabel('Back'),
              h.OnClick(Message.ClickedBack()),
            ],
            ['←'],
          ),
          h.input([
            h.Type('search'),
            h.Class('field min-w-0 flex-1 py-2'),
            h.Placeholder('Find a song'),
            h.AriaLabel('Find a song'),
            h.Autofocus(true),
            h.Value(query),
            h.OnInput(value => Message.ChangedSongQuery({ value })),
          ]),
        ],
      ),
      h.div(
        [h.Class('min-h-0 flex-1 overflow-y-auto px-4')],
        [asyncView(model.songs, listView, h)],
      ),
    ],
  )
}

const confirmDiscardView = (prompt: string, h: HtmlBuilder<Message>): Html =>
  h.div(
    [
      h.Role('alertdialog'),
      h.AriaLabel(prompt),
      h.Class(
        'flex flex-wrap items-center gap-3 rounded-lg border border-signal/40 bg-signal/10 px-3 py-2',
      ),
    ],
    [
      h.p([h.Class('flex-1 text-sm')], [prompt]),
      h.button(
        [
          h.Type('button'),
          h.Class('key min-h-0 py-1.5'),
          h.OnClick(Message.ClickedKeepTake()),
        ],
        ['Keep'],
      ),
      h.button(
        [
          h.Type('button'),
          h.Class('key key-signal min-h-0 py-1.5'),
          h.OnClick(Message.ClickedConfirmDiscard()),
        ],
        ['Discard'],
      ),
    ],
  )

const DISCARD_FOR_GOOD = 'It is deleted from this device for good.'

const capturedDiscardView = (h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class('mt-auto pt-6 pb-[max(1rem,env(safe-area-inset-bottom))]')],
    [confirmDiscardView(`Discard this take? ${DISCARD_FOR_GOOD}`, h)],
  )

const capturedView = (
  model: Model,
  step: SaveStep,
  h: HtmlBuilder<Message>,
): Html =>
  step._tag === 'Choosing'
    ? // No typing here, so the choice sits at the bottom in thumb reach.
      h.div(
        [
          h.Class(
            'mt-auto flex flex-col gap-3 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))]',
          ),
        ],
        [
          h.div(
            [h.Class('grid grid-cols-2 gap-3')],
            [
              h.button(
                [
                  h.Type('button'),
                  h.Class('key key-signal h-16'),
                  h.OnClick(Message.ClickedNewSong()),
                ],
                ['+ New song'],
              ),
              h.button(
                [
                  h.Type('button'),
                  h.Class('key key-ink h-16'),
                  h.OnClick(Message.ClickedAddToSong()),
                ],
                ['→ Add to song'],
              ),
            ],
          ),
        ],
      )
    : // Naming sits right under the display, above the keyboard; the other
      // steps have no typing, so they stay at the bottom in thumb reach.
      h.div(
        [
          h.Class(
            `panel flex flex-col gap-4 p-4 ${step._tag === 'NamingSong' ? '' : 'mt-auto mb-[max(1rem,env(safe-area-inset-bottom))]'}`,
          ),
        ],
        [
          SaveStep.match(step, {
            Choosing: () => h.empty,
            NamingSong: ({ title }) =>
              h.form(
                [
                  h.Class('flex flex-col gap-3'),
                  h.OnSubmit(Message.SubmittedNewSong()),
                ],
                [
                  h.label(
                    [h.Class('label'), h.For('new-song-title')],
                    ['Song title'],
                  ),
                  h.input([
                    h.Id('new-song-title'),
                    h.Class('field'),
                    h.Value(title),
                    h.Autofocus(true),
                    h.Autocomplete('off'),
                    h.OnInput(value => Message.ChangedNewSongTitle({ value })),
                  ]),
                  h.div(
                    [h.Class('flex gap-3')],
                    [
                      h.button(
                        [
                          h.Type('button'),
                          h.Class('key'),
                          h.OnClick(Message.ClickedBack()),
                        ],
                        ['← Back'],
                      ),
                      h.button(
                        [h.Type('submit'), h.Class('key key-signal flex-1')],
                        ['Save song'],
                      ),
                    ],
                  ),
                ],
              ),
            PickingSong: ({ query }) => songPickerView(model, query, h),
            Confirming: ({ title }) =>
              h.div(
                [h.Class('flex flex-col gap-3')],
                [
                  h.p(
                    [h.Class('text-lg')],
                    ['Add this take to ', h.strong([], [title]), '?'],
                  ),
                  h.div(
                    [h.Class('flex gap-3')],
                    [
                      h.button(
                        [
                          h.Type('button'),
                          h.Class('key'),
                          h.OnClick(Message.ClickedAddToSong()),
                        ],
                        ['Change'],
                      ),
                      h.button(
                        [
                          h.Type('button'),
                          h.Class('key key-signal flex-1'),
                          h.OnClick(Message.ClickedConfirmAttach()),
                        ],
                        ['Confirm'],
                      ),
                    ],
                  ),
                ],
              ),
            Saving: ({ target }) =>
              h.p(
                [h.Class('label py-3'), h.AriaLive('polite')],
                [
                  `Uploading to ${SaveTarget.match(target, {
                    NewSong: ({ title }) => title,
                    ExistingSong: ({ title }) => title,
                  })}…`,
                ],
              ),
            Failed: ({ reason }) =>
              h.div(
                [h.Class('flex flex-col gap-3')],
                [
                  h.p([h.Class('text-sm text-signal')], [reason]),
                  h.p(
                    [h.Class('text-sm text-ink-soft')],
                    ['The take is kept on this device until it uploads.'],
                  ),
                  h.div(
                    [h.Class('flex gap-3')],
                    [
                      h.button(
                        [
                          h.Type('button'),
                          h.Class('key'),
                          h.OnClick(Message.ClickedBack()),
                        ],
                        ['← Back'],
                      ),
                      h.button(
                        [
                          h.Type('button'),
                          h.Class('key key-signal flex-1'),
                          h.OnClick(Message.ClickedRetrySave()),
                        ],
                        ['Retry upload'],
                      ),
                    ],
                  ),
                ],
              ),
          }),
        ],
      )

const byCapturedAtDescending = Order.flip(
  Order.mapInput(Order.Number, (take: StashedTake) => take.capturedAt),
)

const stashedRowView = (
  model: Model,
  take: StashedTake,
  h: HtmlBuilder<Message>,
): Html => {
  const takeName = `${defaultIdeaTitle(take.capturedAt)} · ${formatDuration(take.durationMs)}`
  return h.keyed('li')(
    take.id,
    [h.Class('flex flex-col gap-2 py-2')],
    [
      h.div(
        [h.Class('flex items-center gap-3')],
        [
          h.span([h.Class('min-w-0 flex-1 truncate text-sm')], [takeName]),
          h.button(
            [
              h.Type('button'),
              h.Class('key w-11 shrink-0 px-0 text-ink-soft hover:text-signal'),
              h.AriaLabel(`Discard ${takeName}`),
              h.OnClick(Message.ClickedDiscard({ id: take.id })),
            ],
            ['✕'],
          ),
          h.button(
            [
              h.Type('button'),
              h.Class('key shrink-0'),
              h.AriaLabel(`Save ${takeName}`),
              h.OnClick(Message.ClickedRecoverStashed({ id: take.id })),
            ],
            ['Save'],
          ),
        ],
      ),
      isPendingDiscard(model, take.id)
        ? confirmDiscardView(`Discard ${takeName}? ${DISCARD_FOR_GOOD}`, h)
        : h.empty,
    ],
  )
}

const stashedView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const isIdle = model.deck._tag === 'Ready' || model.deck._tag === 'MicBlocked'
  const unsaved = Array.sort(model.stashed, byCapturedAtDescending)
  if (!isIdle || Array.isReadonlyArrayEmpty(unsaved)) {
    return h.empty
  }
  return h.section(
    [h.Class('panel flex flex-col gap-2 p-4')],
    [
      h.h2(
        [h.Class('label text-signal')],
        [`${unsaved.length} unsaved on this device`],
      ),
      h.ul(
        [h.Class('divide-y divide-alu-dark')],
        Array.map(unsaved, take => stashedRowView(model, take, h)),
      ),
    ],
  )
}

const noticeView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const blockedReason =
    model.deck._tag === 'MicBlocked'
      ? Option.some(model.deck.reason)
      : Option.none()
  return Option.match(
    Option.orElse(blockedReason, () => model.maybeNotice),
    {
      onNone: () => h.empty,
      onSome: notice =>
        h.div(
          [
            h.Role('alert'),
            h.Class(
              'flex items-start justify-between gap-3 rounded-lg border border-signal/40 bg-signal/10 px-3 py-2 text-sm',
            ),
          ],
          [
            h.span([], [notice]),
            h.button(
              [
                h.Type('button'),
                h.Class('label hover:text-signal'),
                h.OnClick(Message.ClickedDismissNotice()),
              ],
              ['OK'],
            ),
          ],
        ),
    },
  )
}

export const view = Submodel.defineView<Model, Message>((model, h): Html => {
  const isCaptured = model.deck._tag === 'Captured'
  // Shrink the display only while typing, so the field stays above the
  // keyboard; otherwise it keeps filling the space.
  const isConfirmingDiscard =
    model.deck._tag === 'Captured' &&
    isPendingDiscard(model, model.deck.take.id)
  const isTyping =
    model.deck._tag === 'Captured' &&
    model.deck.step._tag === 'NamingSong' &&
    !isConfirmingDiscard
  return h.div(
    [h.Class('mx-auto flex w-full max-w-xl flex-1 flex-col gap-3')],
    [
      noticeView(model, h),
      screenView(model, isTyping, h),
      Deck.match(model.deck, {
        Captured: ({ step }) =>
          isConfirmingDiscard
            ? capturedDiscardView(h)
            : capturedView(model, step, h),
        Ready: () => stashedView(model, h),
        Arming: () => h.empty,
        CountingIn: () => h.empty,
        Recording: () => h.empty,
        Paused: () => h.empty,
        Stopping: () => h.empty,
        MicBlocked: () => stashedView(model, h),
      }),
      isCaptured ? h.empty : controlsView(model, h),
    ],
  )
})

// SONG STRIP
// The recorder as one docked row, for recording a take while reading a song
// (its lyrics, say) without leaving the page. It drives the same deck, so a
// take started here keeps rolling across navigation and lands in the same
// stash and save flow as the full recorder.

export interface SongStripInputs {
  readonly songId: SongId
  readonly songTitle: string
}

// NOTE: Ready is the only state where a song page shows its usual dock with a
// record key beside it; every other state takes the whole dock row.
export const isIdle = (model: Model): boolean => model.deck._tag === 'Ready'

const stripDisplay = (
  label: string,
  detail: string,
  isLive: boolean,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Class(
        'lcd flex h-12 min-w-0 flex-1 items-center justify-between gap-3 px-3 text-[11px] uppercase tracking-[0.2em]',
      ),
      h.AriaLive('polite'),
    ],
    [
      h.span(
        [h.Class(`shrink-0 ${isLive ? 'text-signal' : 'text-lcd-dim'}`)],
        [label],
      ),
      h.span(
        [h.Class('min-w-0 truncate font-mono text-sm text-lcd-ink')],
        [detail],
      ),
    ],
  )

const stripKey = (
  label: string,
  glyph: string,
  tone: string,
  message: Message,
  h: HtmlBuilder<Message>,
): Html =>
  h.button(
    [
      h.Type('button'),
      h.Class(`key ${tone} h-12 shrink-0 px-4 text-sm`),
      h.AriaLabel(label),
      h.OnClick(message),
    ],
    [glyph],
  )

const stripRow = (
  children: ReadonlyArray<Html>,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Class('flex min-w-0 flex-1 items-center gap-2'),
      h.AriaLabel('Recorder'),
      h.Role('group'),
    ],
    children,
  )

const unsavedStripView = (
  take: StashedTake,
  { songId, songTitle }: SongStripInputs,
  h: HtmlBuilder<Message>,
): Html =>
  stripRow(
    [
      stripDisplay('Take', formatDuration(take.durationMs), false, h),
      stripKey(
        'Discard this take',
        '✕',
        '',
        Message.ClickedDiscard({ id: take.id }),
        h,
      ),
      h.button(
        [
          h.Type('button'),
          h.Class('key key-signal h-12 shrink-0 px-4 text-sm'),
          h.AriaLabel(`Save this take to ${songTitle}`),
          h.OnClick(Message.ClickedSaveToSong({ songId, title: songTitle })),
        ],
        ['Save take'],
      ),
    ],
    h,
  )

const capturedStripView = (
  model: Model,
  take: StashedTake,
  step: SaveStep,
  inputs: SongStripInputs,
  h: HtmlBuilder<Message>,
): Html => {
  if (!Option.contains(model.maybePresetSongId, inputs.songId)) {
    return stripRow(
      [
        stripDisplay('Not saved', formatDuration(take.durationMs), true, h),
        h.a(
          [
            h.Href(captureRouter({ maybeSongId: model.maybePresetSongId })),
            h.Class('key key-ink h-12 shrink-0 px-4 text-sm'),
          ],
          ['Open recorder'],
        ),
      ],
      h,
    )
  }
  if (isPendingDiscard(model, take.id)) {
    return h.div(
      [
        h.Role('alertdialog'),
        h.AriaLabel(`Discard this take? ${DISCARD_FOR_GOOD}`),
        h.Class('flex min-w-0 flex-1 items-center gap-2'),
      ],
      [
        h.p(
          [h.Class('min-w-0 flex-1 text-sm leading-tight')],
          ['Discard this take for good?'],
        ),
        stripKey('Keep', 'Keep', '', Message.ClickedKeepTake(), h),
        stripKey(
          'Discard',
          'Discard',
          'key-signal',
          Message.ClickedConfirmDiscard(),
          h,
        ),
      ],
    )
  }
  return SaveStep.match(step, {
    Saving: () =>
      stripRow(
        [stripDisplay('Uploading', formatDuration(take.durationMs), false, h)],
        h,
      ),
    Failed: ({ reason }) =>
      stripRow(
        [
          h.p(
            [h.Class('min-w-0 flex-1 text-xs leading-tight text-signal')],
            [reason],
          ),
          stripKey(
            'Discard this take',
            '✕',
            '',
            Message.ClickedDiscard({ id: take.id }),
            h,
          ),
          stripKey(
            'Retry upload',
            'Retry',
            'key-signal',
            Message.ClickedRetrySave(),
            h,
          ),
        ],
        h,
      ),
    Choosing: () => unsavedStripView(take, inputs, h),
    NamingSong: () => unsavedStripView(take, inputs, h),
    PickingSong: () => unsavedStripView(take, inputs, h),
    Confirming: () => unsavedStripView(take, inputs, h),
  })
}

export const songStripView = Submodel.defineView<
  Model,
  Message,
  SongStripInputs
>((model, inputs, h): Html =>
  Deck.match(model.deck, {
    Ready: () =>
      h.button(
        [
          h.Type('button'),
          h.Class('key key-signal h-12 flex-1 text-sm'),
          h.AriaLabel('Record a take'),
          h.OnClick(Message.ClickedRecordForSong({ songId: inputs.songId })),
        ],
        ['● Rec'],
      ),
    MicBlocked: ({ reason }) =>
      stripRow(
        [
          h.p(
            [
              h.Role('alert'),
              h.Class('min-w-0 flex-1 text-xs leading-tight text-signal'),
            ],
            [reason],
          ),
          stripKey('Dismiss', 'OK', '', Message.ClickedDismissNotice(), h),
          stripKey(
            'Try the microphone again',
            '● Retry',
            'key-signal',
            Message.ClickedRecordForSong({ songId: inputs.songId }),
            h,
          ),
        ],
        h,
      ),
    Arming: () =>
      stripRow([stripDisplay('Arming', 'Opening mic…', false, h)], h),
    CountingIn: ({ remainingSeconds }) =>
      stripRow(
        [
          stripDisplay('Count-in', `${remainingSeconds}`, true, h),
          stripKey(
            'Cancel count-in',
            '✕ Cancel',
            '',
            Message.ClickedCancelCountIn(),
            h,
          ),
        ],
        h,
      ),
    Recording: () =>
      stripRow(
        [
          stripDisplay('● Rec', formatDuration(elapsedMs(model)), true, h),
          stripKey('Pause', '❚❚', '', Message.ClickedPause(), h),
          stripKey(
            'Stop and keep this take',
            '■ Stop',
            'key-signal',
            Message.ClickedStop(),
            h,
          ),
        ],
        h,
      ),
    Paused: () =>
      stripRow(
        [
          stripDisplay('Paused', formatDuration(elapsedMs(model)), false, h),
          stripKey('Resume', '●', '', Message.ClickedPause(), h),
          stripKey(
            'Stop and keep this take',
            '■ Stop',
            'key-signal',
            Message.ClickedStop(),
            h,
          ),
        ],
        h,
      ),
    Stopping: () =>
      stripRow(
        [stripDisplay('Saving', formatDuration(elapsedMs(model)), false, h)],
        h,
      ),
    Captured: ({ take, step }) =>
      capturedStripView(model, take, step, inputs, h),
  }),
)

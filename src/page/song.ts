import { Array, Effect, Option, Schema, String } from 'effect'
import { AsyncData, Command, Submodel, Update } from 'foldkit'
import * as Dom from 'foldkit/dom'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { pushUrl } from 'foldkit/navigation'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import * as Listbox from '@foldkit/ui/listbox'

import { describeFailure, readAudioDuration, uploadTake, withApi } from '../api'
import * as Deck from '../deck'
import { Track } from '../player'
import { captureRouter, libraryRouter } from '../route'
import {
  LinkShare,
  ShareLinkOutcome,
  linkShareAfter,
  shareSongLink,
} from '../shareLink'
import { SongChanges } from '../shared/api'
import {
  Album,
  AlbumId,
  LyricVersion,
  LyricVersionId,
  ReleaseStatus,
  Song,
  SongDetail,
  SongId,
  Take,
  TakeId,
  formatDuration,
  formatTakeNumber,
  releaseStatuses,
} from '../shared/domain'
import {
  canShareFile,
  prepareTakeFile,
  saveFile,
  shareFile,
} from '../takeDownload'
import {
  asyncView,
  dockView,
  formatDateTime,
  formatFileSize,
  releaseStatusLabel,
} from '../ui'
import { takeTrack } from './library'

// MODEL

const SongDetailData = AsyncData.Schema(SongDetail, Schema.String)

export const Tab = Schema.Literals(['Takes', 'Lyrics'])
export type Tab = typeof Tab.Type

export const TitleEditor = defineTaggedUnion({
  Closed: {},
  Editing: { draft: Schema.String },
})

export const AlbumCreator = defineTaggedUnion({
  Closed: {},
  Open: { title: Schema.String },
})

export const Upload = defineTaggedUnion({
  Idle: {},
  Uploading: { fileName: Schema.String },
  Failed: { reason: Schema.String },
})

export const LyricsSave = defineTaggedUnion({
  Idle: {},
  Saving: {},
  Failed: { reason: Schema.String },
})

// A take on its way out as a file: fetched (and converted to WAV when its
// format would not import into phone and social apps), then saved or shared
// with the artist's own tap so phones allow it.
export const TakeDownload = defineTaggedUnion({
  Idle: {},
  Preparing: { takeId: TakeId },
  Ready: {
    takeId: TakeId,
    file: Schema.instanceOf(File),
    maybeNote: Schema.Option(Schema.String),
    canShare: Schema.Boolean,
  },
  Failed: { takeId: TakeId, reason: Schema.String },
})
export type TakeDownload = typeof TakeDownload.Type

export const PendingDelete = defineTaggedUnion({
  None: {},
  Take: { takeId: TakeId },
  Song: {},
})

export const Model = Schema.Struct({
  songId: SongId,
  detail: SongDetailData.schema,
  tab: Tab,
  titleEditor: TitleEditor,
  albumCreator: AlbumCreator,
  upload: Upload,
  lyricsDraft: Schema.String,
  lyricsSave: LyricsSave,
  maybeViewedVersionId: Schema.Option(LyricVersionId),
  isEditingLyrics: Schema.Boolean,
  pendingDelete: PendingDelete,
  takeDownload: TakeDownload,
  linkShare: LinkShare,
  maybeError: Schema.Option(Schema.String),
  albumMenu: Listbox.Model,
  releaseMenu: Listbox.Model,
  versionMenu: Listbox.Model,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  SucceededLoadSong: { detail: SongDetail },
  FailedLoadSong: { reason: Schema.String },
  SelectedTab: { tab: Tab },
  ClickedRename: {},
  ChangedTitleDraft: { value: Schema.String },
  SubmittedTitle: {},
  ClickedCancelRename: {},
  SelectedStatus: { status: ReleaseStatus },
  SelectedAlbum: { value: Schema.String },
  ChangedNewAlbumTitle: { value: Schema.String },
  SubmittedNewAlbum: {},
  ClickedCancelNewAlbum: {},
  ClickedMakePrimary: { takeId: TakeId },
  ClickedPlayTake: { takeId: TakeId },
  ClickedPlayAll: {},
  ChangedTakeLabel: { takeId: TakeId, value: Schema.String },
  ClickedDeleteTake: { takeId: TakeId },
  ClickedDownloadTake: { takeId: TakeId },
  SucceededPrepareTakeFile: {
    takeId: TakeId,
    file: Schema.instanceOf(File),
    maybeNote: Schema.Option(Schema.String),
    canShare: Schema.Boolean,
  },
  FailedPrepareTakeFile: { takeId: TakeId, reason: Schema.String },
  ClickedSaveTakeFile: {},
  ClickedShareTakeFile: {},
  ClickedCloseTakeFile: {},
  CompletedSaveTakeFile: {},
  CompletedShareTakeFile: {},
  FailedShareTakeFile: { reason: Schema.String },
  ClickedShareSong: {},
  CompletedShareSongLink: { outcome: ShareLinkOutcome },
  FailedShareSongLink: { reason: Schema.String },
  ClickedDeleteSong: {},
  ClickedConfirmDelete: {},
  ClickedCancelDelete: {},
  SelectedFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  ChangedLyrics: { value: Schema.String },
  ClickedSaveLyrics: {},
  SelectedLyricVersion: { versionId: LyricVersionId },
  ClickedBackToDraft: {},
  ClickedRestoreVersion: {},
  ClickedEditLyrics: {},
  ClickedCancelEditLyrics: {},
  ClickedDoneEditingLyrics: {},
  CompletedFocusLyrics: {},
  ClickedDismissError: {},
  SucceededUpdateSong: { song: Song },
  SucceededCreateAlbum: { album: Album, song: Song },
  SucceededUpdateTake: { take: Take },
  SucceededDeleteTake: { takeId: TakeId },
  SucceededDeleteSong: {},
  SucceededUploadFile: { song: Song, take: Take },
  FailedUploadFile: { reason: Schema.String },
  SucceededSaveLyrics: { version: LyricVersion },
  FailedSaveLyrics: { reason: Schema.String },
  FailedAction: { reason: Schema.String },
  CompletedNavigateToLibrary: {},
  GotAlbumMenuMessage: { message: Listbox.Message },
  GotReleaseMenuMessage: { message: Listbox.Message },
  GotVersionMenuMessage: { message: Listbox.Message },
  GotRecorderMessage: { message: Deck.Message },
})
export type Message = typeof Message.Type

export const OutMessage = defineMessageUnion({
  RequestedPlayback: { queue: Schema.Array(Track), startIndex: Schema.Number },
  GotRecorderMessage: { message: Deck.Message },
})
export type OutMessage = typeof OutMessage.Type

// COMMAND

const failAction = (error: unknown) =>
  Effect.succeed(Message.FailedAction({ reason: describeFailure(error) }))

const LoadSong = Command.define('LoadSong', {
  args: { songId: SongId },
  messages: [Message.SucceededLoadSong, Message.FailedLoadSong],
  execute: ({ songId }) =>
    withApi(client => client.studio.song({ params: { songId } })).pipe(
      Effect.map(detail => Message.SucceededLoadSong({ detail })),
      Effect.catch(error =>
        Effect.succeed(
          Message.FailedLoadSong({ reason: describeFailure(error) }),
        ),
      ),
    ),
})

const UpdateSong = Command.define('UpdateSong', {
  args: { songId: SongId, changes: SongChanges },
  messages: [Message.SucceededUpdateSong, Message.FailedAction],
  execute: ({ songId, changes }) =>
    withApi(client =>
      client.studio.updateSong({ params: { songId }, payload: changes }),
    ).pipe(
      Effect.map(song => Message.SucceededUpdateSong({ song })),
      Effect.catch(failAction),
    ),
})

const CreateAlbumForSong = Command.define('CreateAlbumForSong', {
  args: { songId: SongId, title: Schema.String },
  messages: [Message.SucceededCreateAlbum, Message.FailedAction],
  execute: ({ songId, title }) =>
    withApi(client =>
      Effect.gen(function* () {
        const album = yield* client.studio.createAlbum({ payload: { title } })
        const song = yield* client.studio.updateSong({
          params: { songId },
          payload: { maybeAlbumId: Option.some(album.id) },
        })
        return Message.SucceededCreateAlbum({ album, song })
      }),
    ).pipe(Effect.catch(failAction)),
})

const LabelTake = Command.define('LabelTake', {
  args: { takeId: TakeId, label: Schema.String },
  messages: [Message.SucceededUpdateTake, Message.FailedAction],
  execute: ({ takeId, label }) =>
    withApi(client =>
      client.studio.updateTake({
        params: { takeId },
        payload: { maybeLabel: Option.some(label) },
      }),
    ).pipe(
      Effect.map(take => Message.SucceededUpdateTake({ take })),
      Effect.catch(failAction),
    ),
})

const DeleteTake = Command.define('DeleteTake', {
  args: { takeId: TakeId },
  messages: [Message.SucceededDeleteTake, Message.FailedAction],
  execute: ({ takeId }) =>
    withApi(client => client.studio.deleteTake({ params: { takeId } })).pipe(
      Effect.as(Message.SucceededDeleteTake({ takeId })),
      Effect.catch(failAction),
    ),
})

const DeleteSong = Command.define('DeleteSong', {
  args: { songId: SongId },
  messages: [Message.SucceededDeleteSong, Message.FailedAction],
  execute: ({ songId }) =>
    withApi(client => client.studio.deleteSong({ params: { songId } })).pipe(
      Effect.as(Message.SucceededDeleteSong()),
      Effect.catch(failAction),
    ),
})

const NavigateToLibrary = Command.define('NavigateToLibrary', {
  messages: [Message.CompletedNavigateToLibrary],
  execute: pushUrl(libraryRouter()).pipe(
    Effect.as(Message.CompletedNavigateToLibrary()),
  ),
})

const lyricsEditorId = 'lyrics-editor'

const FocusLyrics = Command.define('FocusLyrics', {
  messages: [Message.CompletedFocusLyrics],
  execute: Dom.focus(`#${lyricsEditorId}`).pipe(
    Effect.ignore,
    Effect.as(Message.CompletedFocusLyrics()),
  ),
})

const UploadFile = Command.define('UploadFile', {
  args: { songId: SongId, file: Schema.instanceOf(File) },
  messages: [Message.SucceededUploadFile, Message.FailedUploadFile],
  execute: ({ songId, file }) =>
    readAudioDuration(file).pipe(
      Effect.flatMap(maybeDurationMs =>
        uploadTake({
          audio: file,
          source: 'Upload',
          maybeDurationMs,
          target: { _tag: 'ExistingSong', songId },
        }),
      ),
      Effect.map(({ song, take }) =>
        Message.SucceededUploadFile({ song, take }),
      ),
      Effect.catch(error =>
        Effect.succeed(
          Message.FailedUploadFile({ reason: describeFailure(error) }),
        ),
      ),
    ),
})

export const PrepareTakeFile = Command.define('PrepareTakeFile', {
  args: {
    takeId: TakeId,
    mimeType: Schema.String,
    songTitle: Schema.String,
    takeNumber: Schema.Number,
    maybeLabel: Schema.Option(Schema.String),
  },
  messages: [Message.SucceededPrepareTakeFile, Message.FailedPrepareTakeFile],
  execute: request =>
    prepareTakeFile(request).pipe(
      Effect.map(({ file, maybeNote }) =>
        Message.SucceededPrepareTakeFile({
          takeId: request.takeId,
          file,
          maybeNote,
          canShare: canShareFile(file),
        }),
      ),
      Effect.catch(error =>
        Effect.succeed(
          Message.FailedPrepareTakeFile({
            takeId: request.takeId,
            reason: error.message,
          }),
        ),
      ),
    ),
})

export const SaveTakeFile = Command.define('SaveTakeFile', {
  args: { file: Schema.instanceOf(File) },
  messages: [Message.CompletedSaveTakeFile],
  execute: ({ file }) =>
    saveFile(file).pipe(Effect.as(Message.CompletedSaveTakeFile())),
})

export const ShareTakeFile = Command.define('ShareTakeFile', {
  args: { file: Schema.instanceOf(File) },
  messages: [Message.CompletedShareTakeFile, Message.FailedShareTakeFile],
  execute: ({ file }) =>
    shareFile(file).pipe(
      Effect.as(Message.CompletedShareTakeFile()),
      Effect.catch(error =>
        Effect.succeed(Message.FailedShareTakeFile({ reason: error.message })),
      ),
    ),
})

const SaveLyrics = Command.define('SaveLyrics', {
  args: { songId: SongId, body: Schema.String },
  messages: [Message.SucceededSaveLyrics, Message.FailedSaveLyrics],
  execute: ({ songId, body }) =>
    withApi(client =>
      client.studio.saveLyrics({ params: { songId }, payload: { body } }),
    ).pipe(
      Effect.map(version => Message.SucceededSaveLyrics({ version })),
      Effect.catch(error =>
        Effect.succeed(
          Message.FailedSaveLyrics({ reason: describeFailure(error) }),
        ),
      ),
    ),
})

// INIT

export const ShareSongLink = Command.define('ShareSongLink', {
  args: { songId: SongId, title: Schema.String },
  messages: [Message.CompletedShareSongLink, Message.FailedShareSongLink],
  execute: ({ songId, title }) =>
    shareSongLink(songId, title).pipe(
      Effect.map(outcome => Message.CompletedShareSongLink({ outcome })),
      Effect.catch(error =>
        Effect.succeed(Message.FailedShareSongLink({ reason: error.message })),
      ),
    ),
})

export const init = (songId: SongId): Update.Return<Model, Message> => ({
  model: {
    songId,
    detail: SongDetailData.Loading(),
    tab: 'Takes',
    titleEditor: TitleEditor.Closed(),
    albumCreator: AlbumCreator.Closed(),
    upload: Upload.Idle(),
    lyricsDraft: '',
    lyricsSave: LyricsSave.Idle(),
    maybeViewedVersionId: Option.none(),
    isEditingLyrics: false,
    pendingDelete: PendingDelete.None(),
    takeDownload: TakeDownload.Idle(),
    linkShare: LinkShare.Idle(),
    maybeError: Option.none(),
    albumMenu: Listbox.init({ id: 'song-album' }),
    releaseMenu: Listbox.init({ id: 'song-release' }),
    versionMenu: Listbox.init({ id: 'song-lyric-version' }),
  },
  commands: [LoadSong({ songId })],
})

// UPDATE

export type UpdateReturn = Update.ReturnWithOutMessage<
  Model,
  Message,
  OutMessage
>

const latestLyrics = (detail: SongDetail): string =>
  Option.match(Array.head(detail.lyricVersions), {
    onNone: () => '',
    onSome: version => version.body,
  })

const modifyDetail = (
  model: Model,
  modify: (detail: SongDetail) => SongDetail,
): Model =>
  modifyFields(model, {
    detail: detail =>
      Option.match(AsyncData.getData(detail), {
        onNone: () => detail,
        onSome: data => SongDetailData.Success({ data: modify(data) }),
      }),
  })

const withSong = (model: Model, song: Song): Model =>
  modifyDetail(model, detail => ({ ...detail, song }))

const withError = (model: Model, reason: string): Model =>
  modifyFields(model, { maybeError: () => Option.some(reason) })

const songChange = (model: Model, changes: SongChanges): UpdateReturn => ({
  model: modifyFields(model, { maybeError: () => Option.none() }),
  commands: [UpdateSong({ songId: model.songId, changes })],
})

const queueOf = (detail: SongDetail): ReadonlyArray<Track> =>
  Array.map(detail.takes, take => takeTrack(detail.song, take))

const playFrom = (
  model: Model,
  maybeTakeId: Option.Option<TakeId>,
): UpdateReturn =>
  Option.match(AsyncData.getData(model.detail), {
    onNone: () => ({ model }),
    onSome: detail => {
      const queue = queueOf(detail)
      const startIndex = Option.getOrElse(
        Option.flatMap(maybeTakeId, takeId =>
          Array.findFirstIndex(queue, track => track.takeId === takeId),
        ),
        () => 0,
      )
      return Array.isReadonlyArrayEmpty(queue)
        ? { model }
        : {
            model,
            outMessage: OutMessage.RequestedPlayback({ queue, startIndex }),
          }
    },
  })

const isDownloadFor = (download: TakeDownload, takeId: TakeId): boolean =>
  download._tag !== 'Idle' && download.takeId === takeId

// Tapping a take's download key again closes its ready file, waits out one
// being prepared, and retries one that failed.
const downloadTake = (model: Model, takeId: TakeId): UpdateReturn => {
  if (
    model.takeDownload._tag === 'Preparing' &&
    model.takeDownload.takeId === takeId
  ) {
    return { model }
  }
  if (
    model.takeDownload._tag === 'Ready' &&
    model.takeDownload.takeId === takeId
  ) {
    return {
      model: modifyFields(model, { takeDownload: () => TakeDownload.Idle() }),
    }
  }
  return Option.match(
    Option.flatMap(AsyncData.getData(model.detail), detail =>
      Option.map(
        Array.findFirst(detail.takes, take => take.id === takeId),
        take => ({ song: detail.song, take }),
      ),
    ),
    {
      onNone: () => ({ model }),
      onSome: ({ song, take }) => ({
        model: modifyFields(model, {
          takeDownload: () => TakeDownload.Preparing({ takeId }),
        }),
        commands: [
          PrepareTakeFile({
            takeId,
            mimeType: take.mimeType,
            songTitle: song.title,
            takeNumber: take.number,
            maybeLabel: take.maybeLabel,
          }),
        ],
      }),
    },
  )
}

const viewedVersion = (model: Model): Option.Option<LyricVersion> =>
  Option.flatMap(model.maybeViewedVersionId, versionId =>
    Option.flatMap(AsyncData.getData(model.detail), detail =>
      Array.findFirst(
        detail.lyricVersions,
        version => version.id === versionId,
      ),
    ),
  )

// PICKERS
// Album and lyric-version pickers are styled listboxes (never native selects).
// Album items: '' (single), an album id, or 'new'. Version items: 'draft' or a
// version id. A pick is handled as the matching existing message.

const AlbumMenu = Listbox.create<string>()
const VersionMenu = Listbox.create<string>()

const foldAlbumMenu = Update.foldChild({
  update: AlbumMenu.update,
  read: (model: Model) => Option.some(model.albumMenu),
  write: (model, next) => modifyFields(model, { albumMenu: () => next }),
  toParentMessage: message => Message.GotAlbumMenuMessage({ message }),
  foldOutMessage:
    ({ value }: Listbox.Selected) =>
    (model: Model): UpdateReturn =>
      update(model, Message.SelectedAlbum({ value })),
})

const ReleaseMenu = Listbox.create<ReleaseStatus>()

const foldReleaseMenu = Update.foldChild({
  update: ReleaseMenu.update,
  read: (model: Model) => Option.some(model.releaseMenu),
  write: (model, next) => modifyFields(model, { releaseMenu: () => next }),
  toParentMessage: message => Message.GotReleaseMenuMessage({ message }),
  foldOutMessage:
    ({ value }: Listbox.Selected<ReleaseStatus>) =>
    (model: Model): UpdateReturn =>
      update(model, Message.SelectedStatus({ status: value })),
})

const foldVersionMenu = Update.foldChild({
  update: VersionMenu.update,
  read: (model: Model) => Option.some(model.versionMenu),
  write: (model, next) => modifyFields(model, { versionMenu: () => next }),
  toParentMessage: message => Message.GotVersionMenuMessage({ message }),
  foldOutMessage:
    ({ value }: Listbox.Selected) =>
    (model: Model): UpdateReturn =>
      Option.exists(AsyncData.getData(model.detail), detail =>
        Option.exists(
          Array.head(detail.lyricVersions),
          latest => latest.id === value,
        ),
      )
        ? update(model, Message.ClickedBackToDraft())
        : update(
            model,
            Message.SelectedLyricVersion({
              versionId: LyricVersionId.make(value),
            }),
          ),
})

// NOTE: The root informs the page when the recorder saved a take to this song,
// so the take list refreshes in place and the open tab is kept.
export const informTakeSaved = (model: Model): UpdateReturn => ({
  model,
  commands: [LoadSong({ songId: model.songId })],
})

export const update = (model: Model, message: Message): UpdateReturn =>
  Message.match<UpdateReturn>(message, {
    GotRecorderMessage: ({ message: recorderMessage }) => ({
      model,
      outMessage: OutMessage.GotRecorderMessage({ message: recorderMessage }),
    }),
    GotAlbumMenuMessage: ({ message: menuMessage }) =>
      foldAlbumMenu(model, menuMessage),
    GotReleaseMenuMessage: ({ message: menuMessage }) =>
      foldReleaseMenu(model, menuMessage),
    GotVersionMenuMessage: ({ message: menuMessage }) =>
      foldVersionMenu(model, menuMessage),
    SucceededLoadSong: ({ detail }) => ({
      model: modifyFields(model, {
        detail: () => SongDetailData.Success({ data: detail }),
        lyricsDraft: () => latestLyrics(detail),
      }),
    }),

    FailedLoadSong: ({ reason }) => ({
      model: modifyFields(model, {
        detail: () => SongDetailData.Failure({ error: reason }),
      }),
    }),

    SelectedTab: ({ tab }) => ({
      model: modifyFields(model, { tab: () => tab }),
    }),

    ClickedRename: () =>
      Option.match(AsyncData.getData(model.detail), {
        onNone: () => ({ model }),
        onSome: detail => ({
          model: modifyFields(model, {
            titleEditor: () =>
              TitleEditor.Editing({ draft: detail.song.title }),
          }),
        }),
      }),

    ChangedTitleDraft: ({ value }) => ({
      model: modifyFields(model, {
        titleEditor: () => TitleEditor.Editing({ draft: value }),
      }),
    }),

    SubmittedTitle: () => {
      if (model.titleEditor._tag !== 'Editing') {
        return { model }
      }
      const title = String.trim(model.titleEditor.draft)
      const closed = modifyFields(model, {
        titleEditor: () => TitleEditor.Closed(),
      })
      return String.isEmpty(title)
        ? { model: closed }
        : songChange(closed, { title })
    },

    ClickedCancelRename: () => ({
      model: modifyFields(model, { titleEditor: () => TitleEditor.Closed() }),
    }),

    SelectedStatus: ({ status }) => songChange(model, { status }),

    SelectedAlbum: ({ value }) => {
      if (value === 'new') {
        return {
          model: modifyFields(model, {
            albumCreator: () => AlbumCreator.Open({ title: '' }),
          }),
        }
      }
      return songChange(model, {
        maybeAlbumId:
          value === '' ? Option.none() : Option.some(AlbumId.make(value)),
      })
    },

    ChangedNewAlbumTitle: ({ value }) => ({
      model: modifyFields(model, {
        albumCreator: () => AlbumCreator.Open({ title: value }),
      }),
    }),

    SubmittedNewAlbum: () => {
      if (model.albumCreator._tag !== 'Open') {
        return { model }
      }
      const title = String.trim(model.albumCreator.title)
      if (String.isEmpty(title)) {
        return { model }
      }
      return {
        model: modifyFields(model, {
          albumCreator: () => AlbumCreator.Closed(),
        }),
        commands: [CreateAlbumForSong({ songId: model.songId, title })],
      }
    },

    ClickedCancelNewAlbum: () => ({
      model: modifyFields(model, { albumCreator: () => AlbumCreator.Closed() }),
    }),

    ClickedMakePrimary: ({ takeId }) =>
      songChange(model, { primaryTakeId: takeId }),

    ClickedPlayTake: ({ takeId }) => playFrom(model, Option.some(takeId)),

    ClickedPlayAll: () => playFrom(model, Option.none()),

    ChangedTakeLabel: ({ takeId, value }) => ({
      model,
      commands: [LabelTake({ takeId, label: value })],
    }),

    ClickedDeleteTake: ({ takeId }) => ({
      model: modifyFields(model, {
        pendingDelete: () => PendingDelete.Take({ takeId }),
      }),
    }),

    ClickedDeleteSong: () => ({
      model: modifyFields(model, { pendingDelete: () => PendingDelete.Song() }),
    }),

    ClickedDownloadTake: ({ takeId }) => downloadTake(model, takeId),

    SucceededPrepareTakeFile: ({ takeId, file, maybeNote, canShare }) =>
      model.takeDownload._tag === 'Preparing' &&
      model.takeDownload.takeId === takeId
        ? {
            model: modifyFields(model, {
              takeDownload: () =>
                TakeDownload.Ready({ takeId, file, maybeNote, canShare }),
            }),
          }
        : { model },

    FailedPrepareTakeFile: ({ takeId, reason }) =>
      model.takeDownload._tag === 'Preparing' &&
      model.takeDownload.takeId === takeId
        ? {
            model: modifyFields(model, {
              takeDownload: () => TakeDownload.Failed({ takeId, reason }),
            }),
          }
        : { model },

    ClickedSaveTakeFile: () =>
      model.takeDownload._tag === 'Ready'
        ? { model, commands: [SaveTakeFile({ file: model.takeDownload.file })] }
        : { model },

    ClickedShareTakeFile: () =>
      model.takeDownload._tag === 'Ready'
        ? {
            model,
            commands: [ShareTakeFile({ file: model.takeDownload.file })],
          }
        : { model },

    ClickedCloseTakeFile: () => ({
      model: modifyFields(model, { takeDownload: () => TakeDownload.Idle() }),
    }),

    CompletedSaveTakeFile: () => ({ model }),

    CompletedShareTakeFile: () => ({ model }),

    FailedShareTakeFile: ({ reason }) => ({ model: withError(model, reason) }),

    ClickedConfirmDelete: () => {
      const cleared = modifyFields(model, {
        pendingDelete: () => PendingDelete.None(),
      })
      return PendingDelete.match<UpdateReturn>(model.pendingDelete, {
        None: () => ({ model }),
        Take: ({ takeId }) => ({
          model: cleared,
          commands: [DeleteTake({ takeId })],
        }),
        Song: () => ({
          model: cleared,
          commands: [DeleteSong({ songId: model.songId })],
        }),
      })
    },

    ClickedCancelDelete: () => ({
      model: modifyFields(model, { pendingDelete: () => PendingDelete.None() }),
    }),

    SelectedFiles: ({ files }) =>
      Option.match(Array.head(files), {
        onNone: () => ({ model }),
        onSome: file => ({
          model: modifyFields(model, {
            upload: () => Upload.Uploading({ fileName: file.name }),
          }),
          commands: [UploadFile({ songId: model.songId, file })],
        }),
      }),

    ChangedLyrics: ({ value }) => ({
      model: modifyFields(model, {
        lyricsDraft: () => value,
        lyricsSave: () => LyricsSave.Idle(),
      }),
    }),

    ClickedSaveLyrics: () =>
      model.lyricsSave._tag === 'Saving'
        ? { model }
        : {
            model: modifyFields(model, {
              lyricsSave: () => LyricsSave.Saving(),
            }),
            commands: [
              SaveLyrics({ songId: model.songId, body: model.lyricsDraft }),
            ],
          },

    SelectedLyricVersion: ({ versionId }) => ({
      model: modifyFields(model, {
        maybeViewedVersionId: () => Option.some(versionId),
      }),
    }),

    ClickedBackToDraft: () => ({
      model: modifyFields(model, { maybeViewedVersionId: () => Option.none() }),
    }),

    // Restoring opens the editor on the old text; Done saves it as a new
    // version, so history is never rewritten.
    ClickedRestoreVersion: () =>
      Option.match(viewedVersion(model), {
        onNone: () => ({ model }),
        onSome: version => ({
          model: modifyFields(model, {
            lyricsDraft: () => version.body,
            maybeViewedVersionId: () => Option.none(),
            isEditingLyrics: () => true,
            lyricsSave: () => LyricsSave.Idle(),
          }),
          commands: [FocusLyrics()],
        }),
      }),

    ClickedEditLyrics: () =>
      Option.match(AsyncData.getData(model.detail), {
        onNone: () => ({ model }),
        onSome: detail => ({
          model: modifyFields(model, {
            lyricsDraft: () => latestLyrics(detail),
            maybeViewedVersionId: () => Option.none(),
            isEditingLyrics: () => true,
            lyricsSave: () => LyricsSave.Idle(),
          }),
          commands: [FocusLyrics()],
        }),
      }),

    ClickedCancelEditLyrics: () => ({
      model: modifyFields(model, {
        isEditingLyrics: () => false,
        lyricsSave: () => LyricsSave.Idle(),
      }),
    }),

    ClickedDoneEditingLyrics: () => {
      const isUnchanged = Option.exists(
        AsyncData.getData(model.detail),
        detail => model.lyricsDraft === latestLyrics(detail),
      )
      if (isUnchanged) {
        return {
          model: modifyFields(model, { isEditingLyrics: () => false }),
        }
      }
      return update(model, Message.ClickedSaveLyrics())
    },

    CompletedFocusLyrics: () => ({ model }),

    ClickedShareSong: () =>
      model.linkShare._tag === 'Sharing'
        ? { model }
        : Option.match(AsyncData.getData(model.detail), {
            onNone: () => ({ model }),
            onSome: ({ song }) => ({
              model: modifyFields(model, {
                linkShare: () => LinkShare.Sharing(),
              }),
              commands: [ShareSongLink({ songId: song.id, title: song.title })],
            }),
          }),
    CompletedShareSongLink: ({ outcome }) => ({
      model: modifyFields(model, {
        linkShare: () => linkShareAfter(outcome),
      }),
    }),
    FailedShareSongLink: ({ reason }) => ({
      model: modifyFields(model, {
        linkShare: () => LinkShare.Failed({ reason }),
      }),
    }),
    ClickedDismissError: () => ({
      model: modifyFields(model, { maybeError: () => Option.none() }),
    }),

    SucceededUpdateSong: ({ song }) => ({ model: withSong(model, song) }),

    SucceededCreateAlbum: ({ album, song }) => ({
      model: modifyDetail(model, detail => ({
        ...detail,
        song,
        albums: Array.prepend(detail.albums, album),
      })),
    }),

    SucceededUpdateTake: ({ take }) => ({
      model: modifyDetail(model, detail => ({
        ...detail,
        takes: Array.map(detail.takes, existing =>
          existing.id === take.id ? take : existing,
        ),
      })),
    }),

    SucceededDeleteTake: ({ takeId }) => ({
      model: isDownloadFor(model.takeDownload, takeId)
        ? modifyFields(model, { takeDownload: () => TakeDownload.Idle() })
        : model,
      commands: [LoadSong({ songId: model.songId })],
    }),

    SucceededDeleteSong: () => ({ model, commands: [NavigateToLibrary()] }),

    SucceededUploadFile: ({ song, take }) => ({
      model: modifyFields(
        modifyDetail(model, detail => ({
          ...detail,
          song,
          takes: Array.append(detail.takes, take),
        })),
        { upload: () => Upload.Idle() },
      ),
    }),

    FailedUploadFile: ({ reason }) => ({
      model: modifyFields(model, { upload: () => Upload.Failed({ reason }) }),
    }),

    SucceededSaveLyrics: ({ version }) => ({
      model: modifyFields(
        modifyDetail(model, detail => ({
          ...detail,
          lyricVersions: Array.prepend(detail.lyricVersions, version),
        })),
        {
          lyricsSave: () => LyricsSave.Idle(),
          isEditingLyrics: () => false,
        },
      ),
    }),

    FailedSaveLyrics: ({ reason }) => ({
      model: modifyFields(model, {
        lyricsSave: () => LyricsSave.Failed({ reason }),
      }),
    }),

    FailedAction: ({ reason }) => ({ model: withError(model, reason) }),

    CompletedNavigateToLibrary: () => ({ model }),
  })

// VIEW
// Device face (see AGENTS.md "Layout rules"): the display holds the song's
// identity and settings (title, release, album); takes or lyrics fill the
// middle; the dock holds the current tab's main actions in thumb reach.

const statusHelp: Record<ReleaseStatus, string> = {
  Private: 'Only you can hear it',
  Shadow: 'Listed publicly, greyed out',
  Released: 'Fans can play it',
}

const lcdButton =
  'rounded-md px-2 py-1 text-[11px] uppercase tracking-[0.2em] hover:text-signal'

// A compact LCD chip that opens a picker.
const chipButtonClass =
  'flex h-8 max-w-full items-center gap-2 rounded-md bg-lcd-ink/10 px-2.5 text-left text-[11px] uppercase tracking-[0.2em] hover:text-signal'

const menuItemsClass =
  'lcd z-30 w-72 p-1.5 text-[11px] uppercase tracking-[0.2em] outline-none'

const menuAnchor = { placement: 'bottom-start', gap: 6, padding: 16 } as const

const menuItemClass = (isActive: boolean, isSelected: boolean): string =>
  `flex cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 ${
    isActive ? 'bg-lcd-ink/10' : ''
  } ${isSelected ? 'text-signal' : 'text-lcd-ink'}`

const statusDot = (status: ReleaseStatus, h: HtmlBuilder<Message>): Html =>
  h.span([
    h.Class(
      `size-2 shrink-0 rounded-full ${
        status === 'Released'
          ? 'bg-signal'
          : status === 'Shadow'
            ? 'border border-signal'
            : 'border border-lcd-ink/60'
      }`,
    ),
    h.AriaHidden(true),
  ])

const titleView = (model: Model, song: Song, h: HtmlBuilder<Message>): Html =>
  TitleEditor.match(model.titleEditor, {
    Closed: () =>
      h.button(
        [
          h.Type('button'),
          h.Class('group min-w-0 text-left'),
          h.AriaLabel(`Rename ${song.title}`),
          h.OnClick(Message.ClickedRename()),
        ],
        [
          h.h1(
            [
              h.Class(
                'font-sans text-2xl font-medium leading-tight tracking-tight group-hover:text-signal sm:text-3xl',
              ),
            ],
            [song.title],
          ),
        ],
      ),
    Editing: ({ draft }) =>
      h.form(
        [
          h.Class('flex items-center gap-2'),
          h.OnSubmit(Message.SubmittedTitle()),
        ],
        [
          h.input([
            h.Class(
              'min-w-0 flex-1 rounded-md border border-lcd-ink/30 bg-transparent px-2 py-1 font-sans text-xl text-lcd-ink outline-none focus:border-signal',
            ),
            h.AriaLabel('Song title'),
            h.Value(draft),
            h.OnInput(value => Message.ChangedTitleDraft({ value })),
          ]),
          h.button(
            [h.Type('submit'), h.Class(`${lcdButton} text-signal`)],
            ['Save'],
          ),
          h.button(
            [
              h.Type('button'),
              h.Class(lcdButton),
              h.OnClick(Message.ClickedCancelRename()),
            ],
            ['✕'],
          ),
        ],
      ),
  })

const releaseView = (model: Model, song: Song, h: HtmlBuilder<Message>): Html =>
  h.submodel({
    slotId: model.releaseMenu.id,
    model: model.releaseMenu,
    view: ReleaseMenu.view,
    viewInputs: {
      items: releaseStatuses,
      maybeSelectedValue: Option.some(song.status),
      ariaLabel: `Release: ${releaseStatusLabel(song.status)}`,
      className: 'shrink-0',
      buttonClassName: `${chipButtonClass} shrink-0 ${song.status === 'Released' ? 'text-signal' : ''}`,
      buttonContent: h.span(
        [h.Class('flex items-center gap-2')],
        [
          statusDot(song.status, h),
          releaseStatusLabel(song.status),
          h.span([h.Class('opacity-50')], ['▾']),
        ],
      ),
      anchor: menuAnchor,
      itemsClassName: menuItemsClass,
      itemToConfig: (status, { isActive, isSelected }) => ({
        className: menuItemClass(isActive, isSelected),
        content: h.span(
          [h.Class('flex items-center gap-3')],
          [
            statusDot(status, h),
            h.span(
              [h.Class('flex flex-col gap-0.5')],
              [
                releaseStatusLabel(status),
                h.span(
                  [h.Class('normal-case tracking-normal opacity-60')],
                  [statusHelp[status]],
                ),
              ],
            ),
          ],
        ),
      }),
    },
    toParentMessage: message => Message.GotReleaseMenuMessage({ message }),
  })

const albumView = (
  model: Model,
  detail: SongDetail,
  h: HtmlBuilder<Message>,
): Html => {
  const current = Option.getOrElse(detail.song.maybeAlbumId, () => '')
  const titleOf = (value: string): string =>
    value === ''
      ? 'No album · single'
      : value === 'new'
        ? '+ New album…'
        : Option.getOrElse(
            Option.map(
              Array.findFirst(detail.albums, album => album.id === value),
              album => album.title,
            ),
            () => 'Album',
          )
  const trackLabel = Option.match(detail.song.maybeTrackNumber, {
    onNone: () => '',
    onSome: trackNumber => ` · ${String.padStart(2, '0')(`${trackNumber}`)}`,
  })
  return AlbumCreator.match(model.albumCreator, {
    Closed: () =>
      h.submodel({
        slotId: model.albumMenu.id,
        model: model.albumMenu,
        view: AlbumMenu.view,
        viewInputs: {
          items: ['', ...Array.map(detail.albums, album => album.id), 'new'],
          maybeSelectedValue: Option.some(current),
          ariaLabel: `Album: ${titleOf(current)}`,
          className: 'min-w-0 flex-1',
          buttonClassName: `${chipButtonClass} min-w-0`,
          buttonContent: h.span(
            [h.Class('flex min-w-0 items-center gap-2')],
            [
              h.span(
                [h.Class('min-w-0 truncate')],
                [
                  current === ''
                    ? 'No album'
                    : `${titleOf(current)}${trackLabel}`,
                ],
              ),
              h.span([h.Class('shrink-0 opacity-50')], ['▾']),
            ],
          ),
          anchor: menuAnchor,
          itemsClassName: menuItemsClass,
          itemsScrollClassName: 'max-h-[50dvh] overflow-y-auto',
          itemToConfig: (item, { isActive, isSelected }) => ({
            className: menuItemClass(isActive, isSelected || item === 'new'),
            content: h.span([h.Class('min-w-0 truncate')], [titleOf(item)]),
          }),
        },
        toParentMessage: message => Message.GotAlbumMenuMessage({ message }),
      }),
    Open: ({ title }) =>
      h.form(
        [
          h.Class('flex w-full items-center gap-2'),
          h.OnSubmit(Message.SubmittedNewAlbum()),
        ],
        [
          h.input([
            h.Class(
              'min-w-0 flex-1 rounded-md border border-lcd-ink/30 bg-transparent px-2 py-1.5 text-sm text-lcd-ink outline-none focus:border-signal',
            ),
            h.AriaLabel('New album title'),
            h.Placeholder('New album title'),
            h.Value(title),
            h.OnInput(value => Message.ChangedNewAlbumTitle({ value })),
          ]),
          h.button(
            [h.Type('submit'), h.Class(`${lcdButton} text-signal`)],
            ['Create'],
          ),
          h.button(
            [
              h.Type('button'),
              h.Class(lcdButton),
              h.OnClick(Message.ClickedCancelNewAlbum()),
            ],
            ['✕'],
          ),
        ],
      ),
  })
}

const confirmView = (prompt: string, h: HtmlBuilder<Message>): Html =>
  h.div(
    [
      h.Role('alertdialog'),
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
          h.OnClick(Message.ClickedCancelDelete()),
        ],
        ['Keep'],
      ),
      h.button(
        [
          h.Type('button'),
          h.Class('key key-signal min-h-0 py-1.5'),
          h.OnClick(Message.ClickedConfirmDelete()),
        ],
        ['Delete'],
      ),
    ],
  )

// NOTE: A private song's link would only say it isn't out, so the button
// shows once the song is listed publicly.
const shareSongButtonView = (
  linkShare: LinkShare,
  song: Song,
  h: HtmlBuilder<Message>,
): Html =>
  song.status === 'Private'
    ? h.empty
    : h.button(
        [
          h.Type('button'),
          h.Class(
            `${lcdButton} shrink-0 disabled:opacity-50 ${linkShare._tag === 'Copied' ? 'text-signal' : ''}`,
          ),
          h.AriaLabel(`Share ${song.title}`),
          h.Title('Share a link to this song on your public page'),
          h.Disabled(linkShare._tag === 'Sharing'),
          h.OnClick(Message.ClickedShareSong()),
        ],
        [
          LinkShare.match(linkShare, {
            Idle: () => '↗ Share',
            Sharing: () => 'Sharing…',
            Copied: () => '✓ Copied',
            Failed: () => '↗ Share',
          }),
        ],
      )

const shareSongStatusView = (
  linkShare: LinkShare,
  h: HtmlBuilder<Message>,
): Html =>
  LinkShare.match(linkShare, {
    Idle: () => h.empty,
    Sharing: () => h.empty,
    Copied: () =>
      h.p(
        [h.Role('status'), h.Class('text-xs text-lcd-dim')],
        ['Link copied. It opens this song on your public page.'],
      ),
    Failed: ({ reason }) =>
      h.p(
        [h.Role('alert'), h.Class('text-xs break-all text-signal')],
        [reason],
      ),
  })

const displayView = (
  model: Model,
  detail: SongDetail,
  h: HtmlBuilder<Message>,
): Html =>
  h.header(
    [h.Class('lcd flex flex-col gap-3 p-4')],
    [
      h.div(
        [h.Class('flex items-start justify-between gap-3')],
        [
          h.div(
            [h.Class('min-w-0 flex-1')],
            [titleView(model, detail.song, h)],
          ),
          shareSongButtonView(model.linkShare, detail.song, h),
        ],
      ),
      h.div(
        [h.Class('flex min-w-0 items-center gap-2')],
        [releaseView(model, detail.song, h), albumView(model, detail, h)],
      ),
      shareSongStatusView(model.linkShare, h),
    ],
  )

const closeTakeFileButton = (h: HtmlBuilder<Message>): Html =>
  h.button(
    [
      h.Type('button'),
      h.Class(
        'flex size-8 shrink-0 items-center justify-center rounded-md text-ink-faint hover:text-signal',
      ),
      h.AriaLabel('Close download'),
      h.OnClick(Message.ClickedCloseTakeFile()),
    ],
    ['✕'],
  )

const takeDownloadView = (
  download: TakeDownload,
  takeName: string,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Role('group'),
      h.AriaLabel(`Download ${takeName}`),
      h.Class(
        'flex flex-col gap-2 rounded-lg border border-alu-dark bg-alu-dark/30 px-3 py-2',
      ),
    ],
    TakeDownload.match(download, {
      Idle: () => [],
      Preparing: () => [
        h.p(
          [h.Class('label py-1.5'), h.AriaLive('polite')],
          [`Preparing ${takeName}…`],
        ),
      ],
      Failed: ({ takeId, reason }) => [
        h.div(
          [h.Class('flex items-center gap-2')],
          [
            h.p(
              [h.Role('alert'), h.Class('flex-1 text-sm text-signal')],
              [reason],
            ),
            h.button(
              [
                h.Type('button'),
                h.Class('key min-h-0 py-1.5'),
                h.OnClick(Message.ClickedDownloadTake({ takeId })),
              ],
              ['Retry'],
            ),
            closeTakeFileButton(h),
          ],
        ),
      ],
      Ready: ({ file, maybeNote, canShare }) => [
        h.div(
          [h.Class('flex items-start gap-2')],
          [
            h.div(
              [h.Class('flex min-w-0 flex-1 flex-col'), h.AriaLive('polite')],
              [
                h.span(
                  [h.Class('truncate text-sm'), h.Title(file.name)],
                  [file.name],
                ),
                h.span(
                  [
                    h.Class(
                      'font-mono text-[10px] uppercase tracking-[0.15em] text-ink-faint',
                    ),
                  ],
                  [`${fileTypeLabel(file)} · ${formatFileSize(file.size)}`],
                ),
              ],
            ),
            closeTakeFileButton(h),
          ],
        ),
        Option.match(maybeNote, {
          onNone: () => h.empty,
          onSome: note => h.p([h.Class('text-xs text-ink-soft')], [note]),
        }),
        h.div(
          [h.Class('flex gap-2')],
          [
            canShare
              ? h.button(
                  [
                    h.Type('button'),
                    h.Class('key key-signal min-h-0 flex-1 py-1.5'),
                    h.OnClick(Message.ClickedShareTakeFile()),
                  ],
                  ['Share…'],
                )
              : h.empty,
            h.button(
              [
                h.Type('button'),
                h.Class(
                  `key min-h-0 flex-1 py-1.5 ${canShare ? '' : 'key-signal'}`,
                ),
                h.OnClick(Message.ClickedSaveTakeFile()),
              ],
              ['↓ Save file'],
            ),
          ],
        ),
      ],
    }),
  )

const fileTypeLabel = (file: File): string =>
  Option.getOrElse(
    Array.last(String.split(file.name, '.')),
    () => 'Audio',
  ).toUpperCase()

const takeView = (
  model: Model,
  song: Song,
  take: Take,
  h: HtmlBuilder<Message>,
): Html => {
  const isPrimary = Option.contains(song.maybePrimaryTakeId, take.id)
  const isPendingDelete =
    model.pendingDelete._tag === 'Take' &&
    model.pendingDelete.takeId === take.id
  const takeName = formatTakeNumber(take.number)
  const isDownloadOpen = isDownloadFor(model.takeDownload, take.id)
  return h.keyed('li')(
    take.id,
    [h.Class('flex flex-col gap-2 py-2')],
    [
      h.div(
        [h.Class('flex items-center gap-3')],
        [
          h.button(
            [
              h.Type('button'),
              h.Class(
                `key size-9 min-h-0 shrink-0 px-0 text-xs ${isPrimary ? 'key-signal' : ''}`,
              ),
              h.AriaLabel(`Play ${takeName}`),
              h.OnClick(Message.ClickedPlayTake({ takeId: take.id })),
            ],
            ['▶'],
          ),
          h.div(
            [h.Class('flex min-w-0 flex-1 flex-col')],
            [
              h.div(
                [h.Class('flex min-w-0 items-center gap-2')],
                [
                  h.span(
                    [
                      h.Class(
                        'shrink-0 font-mono text-xs tracking-[0.15em] whitespace-nowrap',
                      ),
                    ],
                    [takeName],
                  ),
                  h.input([
                    h.Class(
                      'min-w-0 flex-1 truncate bg-transparent text-sm outline-none placeholder:text-ink-faint focus:text-signal',
                    ),
                    h.Placeholder('Add a label'),
                    h.AriaLabel(`Label for ${takeName}`),
                    h.Value(Option.getOrElse(take.maybeLabel, () => '')),
                    h.OnChange(value =>
                      Message.ChangedTakeLabel({ takeId: take.id, value }),
                    ),
                  ]),
                ],
              ),
              h.span(
                [
                  h.Class(
                    'truncate font-mono text-[10px] uppercase tracking-[0.15em] text-ink-faint',
                  ),
                ],
                [
                  isPrimary
                    ? h.span([h.Class('text-signal')], ['Primary · '])
                    : h.empty,
                  `${Option.match(take.maybeDurationMs, { onNone: () => '--:--', onSome: formatDuration })} · ${take.source === 'Recording' ? 'Rec' : 'Upload'} · ${formatDateTime(take.createdAt)}`,
                ],
              ),
            ],
          ),
          // Primary-take selector: a radio LED, one lit per song. Lit = this
          // take is the one fans hear; tap a dark one to switch to it.
          isPrimary
            ? h.span(
                [
                  h.Class('flex size-9 shrink-0 items-center justify-center'),
                  h.Title('Primary take: the one fans hear'),
                  h.AriaLabel(`${takeName} is the primary take`),
                ],
                [
                  h.span([
                    h.Class(
                      'size-3 rounded-full bg-signal shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-signal)_20%,transparent),0_0_8px_var(--color-signal)]',
                    ),
                    h.AriaHidden(true),
                  ]),
                ],
              )
            : h.button(
                [
                  h.Type('button'),
                  h.Class(
                    'group flex size-9 shrink-0 items-center justify-center rounded-md',
                  ),
                  h.Title('Make this the primary take'),
                  h.AriaLabel(`Make ${takeName} the primary take`),
                  h.OnClick(Message.ClickedMakePrimary({ takeId: take.id })),
                ],
                [
                  h.span([
                    h.Class(
                      'size-3 rounded-full border-2 border-ink-faint group-hover:border-signal',
                    ),
                    h.AriaHidden(true),
                  ]),
                ],
              ),
          h.button(
            [
              h.Type('button'),
              h.Class(
                `flex size-9 shrink-0 items-center justify-center rounded-md hover:text-signal ${isDownloadOpen ? 'text-signal' : 'text-ink-faint'}`,
              ),
              h.Title('Download this take'),
              h.AriaLabel(`Download ${takeName}`),
              h.AriaExpanded(isDownloadOpen),
              h.OnClick(Message.ClickedDownloadTake({ takeId: take.id })),
            ],
            ['↓'],
          ),
          h.button(
            [
              h.Type('button'),
              h.Class(
                'flex size-9 shrink-0 items-center justify-center rounded-md text-ink-faint hover:text-signal',
              ),
              h.AriaLabel(`Delete ${takeName}`),
              h.OnClick(Message.ClickedDeleteTake({ takeId: take.id })),
            ],
            ['✕'],
          ),
        ],
      ),
      isDownloadOpen
        ? takeDownloadView(model.takeDownload, takeName, h)
        : h.empty,
      isPendingDelete
        ? confirmView(`Delete ${takeName}? The audio is removed for good.`, h)
        : h.empty,
    ],
  )
}

const uploadStatusView = (model: Model, h: HtmlBuilder<Message>): Html =>
  Upload.match(model.upload, {
    Idle: () => h.empty,
    Uploading: ({ fileName }) =>
      h.p(
        [h.Class('label px-1'), h.AriaLive('polite')],
        [`Uploading ${fileName}…`],
      ),
    Failed: ({ reason }) =>
      h.p([h.Role('alert'), h.Class('px-1 text-sm text-signal')], [reason]),
  })

const takesView = (
  model: Model,
  detail: SongDetail,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [h.Class('flex flex-col gap-2')],
    [
      uploadStatusView(model, h),
      Array.match(detail.takes, {
        onEmpty: () =>
          h.p(
            [h.Class('label py-10 text-center')],
            ['No takes yet. Record one below.'],
          ),
        onNonEmpty: takes =>
          h.section(
            [h.Class('panel px-3 py-1')],
            [
              h.ol(
                [h.Class('divide-y divide-alu-dark')],
                Array.map(takes, take => takeView(model, detail.song, take, h)),
              ),
            ],
          ),
      }),
    ],
  )

const versionNumber = (detail: SongDetail, versionId: string): number =>
  Option.getOrElse(
    Option.map(
      Array.findFirstIndex(
        detail.lyricVersions,
        version => version.id === versionId,
      ),
      index => detail.lyricVersions.length - index,
    ),
    () => 0,
  )

const versionMenuView = (
  model: Model,
  detail: SongDetail,
  shown: LyricVersion,
  h: HtmlBuilder<Message>,
): Html => {
  const labelOf = (versionId: string): string =>
    Option.getOrElse(
      Option.map(
        Array.findFirst(
          detail.lyricVersions,
          version => version.id === versionId,
        ),
        version =>
          `v${versionNumber(detail, versionId)} · ${formatDateTime(version.createdAt)}`,
      ),
      () => versionId,
    )
  const isLatest = Option.exists(
    Array.head(detail.lyricVersions),
    latest => latest.id === shown.id,
  )
  return h.submodel({
    slotId: model.versionMenu.id,
    model: model.versionMenu,
    view: VersionMenu.view,
    viewInputs: {
      items: Array.map(detail.lyricVersions, version => version.id),
      maybeSelectedValue: Option.some(shown.id),
      ariaLabel: `Lyrics version: ${labelOf(shown.id)}`,
      className: 'min-w-0',
      buttonClassName: `flex h-8 max-w-full items-center gap-2 rounded-md px-2 font-mono text-[10px] uppercase tracking-[0.2em] hover:text-signal ${isLatest ? 'text-ink-faint' : 'bg-signal/10 text-signal'}`,
      buttonContent: h.span(
        [h.Class('flex min-w-0 items-center gap-2')],
        [
          h.span(
            [h.Class('min-w-0 truncate')],
            [
              isLatest
                ? `${labelOf(shown.id)}`
                : `Viewing ${labelOf(shown.id)}`,
            ],
          ),
          detail.lyricVersions.length > 1
            ? h.span([h.Class('shrink-0 opacity-60')], ['▾'])
            : h.empty,
        ],
      ),
      isButtonDisabled: detail.lyricVersions.length < 2,
      anchor: menuAnchor,
      itemsClassName: menuItemsClass,
      itemsScrollClassName: 'max-h-[50dvh] overflow-y-auto',
      itemToConfig: (item, { isActive, isSelected }) => ({
        className: menuItemClass(isActive, isSelected),
        content: h.span([h.Class('min-w-0 truncate')], [labelOf(item)]),
      }),
    },
    toParentMessage: message => Message.GotVersionMenuMessage({ message }),
  })
}

// Lyrics read like a lyric sheet: section tags such as [Chorus] become
// small labels, blank lines become breathing room.
const isSectionTag = (line: string): boolean => /^\s*\[.+\]\s*$/.test(line)

const lyricSheetView = (body: string, h: HtmlBuilder<Message>): Html =>
  h.span(
    [h.Class('flex flex-col')],
    Array.map(body.split('\n'), line =>
      isSectionTag(line)
        ? h.span(
            [
              h.Class(
                'mt-3 block font-mono text-[10px] uppercase tracking-[0.25em] text-ink-faint first:mt-0',
              ),
            ],
            [line.trim().slice(1, -1)],
          )
        : String.isEmpty(line.trim())
          ? h.span([h.Class('block h-4'), h.AriaHidden(true)])
          : h.span([h.Class('block')], [line]),
    ),
  )

const lyricsView = (
  model: Model,
  detail: SongDetail,
  h: HtmlBuilder<Message>,
): Html =>
  Option.match(
    Option.orElse(viewedVersion(model), () => Array.head(detail.lyricVersions)),
    {
      onNone: () =>
        h.button(
          [
            h.Type('button'),
            h.Class(
              'panel flex flex-col items-center gap-2 px-4 py-14 text-center hover:text-signal',
            ),
            h.OnClick(Message.ClickedEditLyrics()),
          ],
          [
            h.span([h.Class('label')], ['No lyrics yet']),
            h.span([h.Class('text-sm text-ink-soft')], ['Tap to write']),
          ],
        ),
      onSome: shown => {
        const isLatest = Option.isNone(model.maybeViewedVersionId)
        return h.div(
          [h.Class('flex flex-col gap-1')],
          [
            h.div(
              [h.Class('flex items-center')],
              [versionMenuView(model, detail, shown, h)],
            ),
            isLatest
              ? h.button(
                  [
                    h.Type('button'),
                    h.Class(
                      'panel px-5 py-4 text-left text-[17px] leading-7 hover:border-signal/40',
                    ),
                    h.AriaLabel('Lyrics. Tap to edit.'),
                    h.OnClick(Message.ClickedEditLyrics()),
                  ],
                  [lyricSheetView(shown.body, h)],
                )
              : h.div(
                  [
                    h.Class(
                      'rounded-2xl border border-dashed border-signal/40 px-5 py-4 text-[17px] leading-7 text-ink-soft',
                    ),
                  ],
                  [lyricSheetView(shown.body, h)],
                ),
          ],
        )
      },
    },
  )

// Full-screen editor. On a phone the keyboard covers half the screen, so
// editing takes the whole face: Cancel and Done sit at the top, where the
// keyboard can't hide them, and the text gets every remaining line.
const lyricsEditorView = (
  model: Model,
  detail: SongDetail,
  h: HtmlBuilder<Message>,
): Html => {
  const isDirty = model.lyricsDraft !== latestLyrics(detail)
  const isSaving = model.lyricsSave._tag === 'Saving'
  return h.div(
    [
      h.Class('fixed inset-0 z-50 flex flex-col bg-alu'),
      h.Role('dialog'),
      h.AriaLabel(`Edit lyrics for ${detail.song.title}`),
    ],
    [
      h.div(
        [
          h.Class(
            'flex items-center gap-3 border-b border-alu-dark px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2',
          ),
        ],
        [
          h.button(
            [
              h.Type('button'),
              h.Class('key h-10 min-h-0 px-3 text-xs'),
              h.OnClick(Message.ClickedCancelEditLyrics()),
            ],
            ['Cancel'],
          ),
          h.div(
            [h.Class('flex min-w-0 flex-1 flex-col items-center')],
            [
              h.span(
                [h.Class('max-w-full truncate text-sm font-medium')],
                [detail.song.title],
              ),
              h.span(
                [h.Class('label text-[9px]'), h.AriaLive('polite')],
                [
                  LyricsSave.match(model.lyricsSave, {
                    Idle: () => (isDirty ? 'Unsaved' : 'No changes'),
                    Saving: () => 'Saving…',
                    Failed: () => 'Not saved',
                  }),
                ],
              ),
            ],
          ),
          h.button(
            [
              h.Type('button'),
              h.Class('key key-signal h-10 min-h-0 px-4 text-xs'),
              h.Disabled(isSaving),
              h.OnClick(Message.ClickedDoneEditingLyrics()),
            ],
            [isSaving ? '…' : 'Done'],
          ),
        ],
      ),
      LyricsSave.match(model.lyricsSave, {
        Idle: () => h.empty,
        Saving: () => h.empty,
        Failed: ({ reason }) =>
          h.p(
            [h.Role('alert'), h.Class('px-4 pt-2 text-sm text-signal')],
            [reason],
          ),
      }),
      h.textarea([
        h.Id(lyricsEditorId),
        h.Class(
          'min-h-0 flex-1 resize-none bg-transparent px-5 py-4 text-[17px] leading-7 outline-none placeholder:text-ink-faint',
        ),
        h.AriaLabel('Lyrics'),
        h.Placeholder('[Verse 1]\nStart writing…'),
        h.Value(model.lyricsDraft),
        h.OnInput(value => Message.ChangedLyrics({ value })),
      ]),
    ],
  )
}

const tabsView = (
  model: Model,
  detail: SongDetail,
  h: HtmlBuilder<Message>,
): Html => {
  const counts: Record<Tab, string> = {
    Takes: `${detail.takes.length}`,
    Lyrics:
      detail.lyricVersions.length === 0
        ? '—'
        : `v${detail.lyricVersions.length}`,
  }
  return h.div(
    [
      h.Class('grid grid-cols-2 gap-1 rounded-xl border border-alu-dark p-1'),
      h.Role('tablist'),
    ],
    Array.map(['Takes', 'Lyrics'] as const, tab =>
      h.button(
        [
          h.Type('button'),
          h.Role('tab'),
          h.AriaSelected(model.tab === tab),
          h.Class(
            `flex items-center justify-center gap-2 rounded-lg py-2 font-mono text-[11px] uppercase tracking-[0.2em] ${
              model.tab === tab
                ? 'bg-ink text-lcd-ink'
                : 'text-ink-soft hover:text-ink'
            }`,
          ),
          h.OnClick(Message.SelectedTab({ tab })),
        ],
        [tab, h.span([h.Class('opacity-60')], [counts[tab]])],
      ),
    ),
  )
}

const errorView = (model: Model, h: HtmlBuilder<Message>): Html =>
  Option.match(model.maybeError, {
    onNone: () => h.empty,
    onSome: reason =>
      h.div(
        [
          h.Role('alert'),
          h.Class(
            'flex items-center justify-between gap-3 rounded-lg border border-signal/40 bg-signal/10 px-3 py-2 text-sm',
          ),
        ],
        [
          h.span([], [reason]),
          h.button(
            [
              h.Type('button'),
              h.Class('label'),
              h.OnClick(Message.ClickedDismissError()),
            ],
            ['OK'],
          ),
        ],
      ),
  })

const recorderView = (
  model: Model,
  detail: SongDetail,
  deck: Deck.Model,
  h: HtmlBuilder<Message>,
): Html =>
  h.submodel({
    slotId: 'song-recorder',
    model: deck,
    view: Deck.songStripView,
    viewInputs: { songId: model.songId, songTitle: detail.song.title },
    toParentMessage: message => Message.GotRecorderMessage({ message }),
  })

// NOTE: Once a take is rolling or waiting to be saved, the recorder takes the
// whole dock on either tab, so stop, save and discard stay in thumb reach
// while the lyrics scroll.
const dockActionsView = (
  model: Model,
  detail: SongDetail,
  { isPlayerActive, deck }: ViewInputs,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> => {
  if (!Deck.isIdle(deck)) {
    return [recorderView(model, detail, deck, h)]
  }
  if (model.tab === 'Lyrics') {
    return Option.match(viewedVersion(model), {
      onNone: () => [
        h.button(
          [
            h.Type('button'),
            h.Class('key key-ink h-12 flex-1 text-sm'),
            h.OnClick(Message.ClickedEditLyrics()),
          ],
          [
            Array.isReadonlyArrayEmpty(detail.lyricVersions)
              ? '✎ Write lyrics'
              : '✎ Edit',
          ],
        ),
        recorderView(model, detail, deck, h),
        ...Option.match(detail.song.maybePrimaryTakeId, {
          onNone: () => [],
          onSome: takeId =>
            isPlayerActive
              ? []
              : [
                  h.button(
                    [
                      h.Type('button'),
                      h.Class('key key-signal h-12 w-14 shrink-0 px-0'),
                      h.AriaLabel('Play the primary take'),
                      h.OnClick(Message.ClickedPlayTake({ takeId })),
                    ],
                    ['▶'],
                  ),
                ],
        }),
      ],
      onSome: version => [
        h.button(
          [
            h.Type('button'),
            h.Class('key h-12 flex-1 text-sm'),
            h.OnClick(Message.ClickedBackToDraft()),
          ],
          ['← Latest'],
        ),
        h.button(
          [
            h.Type('button'),
            h.Class('key key-ink h-12 flex-1 text-sm'),
            h.OnClick(Message.ClickedRestoreVersion()),
          ],
          [`Restore v${versionNumber(detail, version.id)}`],
        ),
      ],
    })
  }
  return [
    h.a(
      [
        h.Href(captureRouter({ maybeSongId: Option.some(model.songId) })),
        h.Class('key key-signal h-12 flex-1 text-sm'),
      ],
      ['● Record'],
    ),
    h.label(
      [h.Class('key h-12 flex-1 cursor-pointer text-sm')],
      [
        '⇪ Upload',
        h.input([
          h.Type('file'),
          h.Accept('audio/*'),
          h.Class('sr-only'),
          h.OnFileChange(files => Message.SelectedFiles({ files })),
        ]),
      ],
    ),
    Array.isReadonlyArrayEmpty(detail.takes) || isPlayerActive
      ? h.empty
      : h.button(
          [
            h.Type('button'),
            h.Class('key h-12 w-14 shrink-0 px-0'),
            h.AriaLabel('Play all takes'),
            h.OnClick(Message.ClickedPlayAll()),
          ],
          ['▶'],
        ),
  ]
}

const detailView = (
  model: Model,
  detail: SongDetail,
  inputs: ViewInputs,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [h.Class('flex flex-1 flex-col gap-3')],
    [
      displayView(model, detail, h),
      errorView(model, h),
      tabsView(model, detail, h),
      model.tab === 'Takes'
        ? takesView(model, detail, h)
        : lyricsView(model, detail, h),
      h.div(
        [h.Class('flex flex-col pt-2')],
        [
          model.pendingDelete._tag === 'Song'
            ? confirmView(
                'Delete this song, every take and all lyric versions?',
                h,
              )
            : h.button(
                [
                  h.Type('button'),
                  h.Class('label self-center py-2 hover:text-signal'),
                  h.OnClick(Message.ClickedDeleteSong()),
                ],
                ['Delete song'],
              ),
        ],
      ),
      dockView(
        inputs.isPlayerActive,
        dockActionsView(model, detail, inputs, h),
        h,
      ),
      model.isEditingLyrics ? lyricsEditorView(model, detail, h) : h.empty,
    ],
  )

export interface ViewInputs {
  readonly isPlayerActive: boolean
  readonly deck: Deck.Model
}

export const view = Submodel.defineView<Model, Message, ViewInputs>(
  (model, inputs, h): Html =>
    asyncView(model.detail, detail => detailView(model, detail, inputs, h), h),
)

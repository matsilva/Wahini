// The artist's capabilities, shared by the JSON API handlers, the audio
// routes and the MCP tools. Callers check that the viewer is the artist; these
// functions hold the rules.

import { Array, Data, Effect, Option, Order, String } from 'effect'

import {
  Invalid,
  NotFound,
  type SongChanges,
  type UploadedTake,
  songPagePath,
} from '../shared/api'
import {
  type AlbumId,
  type Catalog,
  MAX_COUNT_IN_SECONDS,
  type Profile,
  PublicTrack,
  type PublicTrack as PublicTrackType,
  type RecorderSettings,
  type Song,
  type SongDetail,
  type SongId,
  type Take,
  TakeId,
  type TakeSource,
  findPublicTrack,
} from '../shared/domain'
import { Env } from './env'
import { playableAudio, playbackMetadata } from './playableAudio'
import { Store } from './store'

// HELPERS

export const requireTitle = (title: string, what: string) => {
  const trimmed = String.trim(title)
  return String.isEmpty(trimmed)
    ? Effect.fail(new Invalid({ message: `${what} needs a title.` }))
    : Effect.succeed(trimmed)
}

export const orNotFound =
  (resource: string) =>
  <A, E, R>(effect: Effect.Effect<Option.Option<A>, E, R>) =>
    effect.pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new NotFound({ resource })),
          onSome: Effect.succeed,
        }),
      ),
    )

// LIBRARY

export const library = Store.use(store => store.library)

export const songDetail = (songId: SongId) =>
  Effect.gen(function* () {
    const store = yield* Store
    const song = yield* orNotFound('song')(store.findSong(songId))
    const [takes, lyricVersions, albums] = yield* Effect.all(
      [
        store.takesForSong(song.id),
        store.lyricVersions(song.id),
        store.listAlbums,
      ],
      { concurrency: 'unbounded' },
    )
    const detail: SongDetail = { song, takes, lyricVersions, albums }
    return detail
  })

// SONGS

export const createSong = (title: string) =>
  Effect.gen(function* () {
    const store = yield* Store
    return yield* store.createSong(yield* requireTitle(title, 'A song'))
  })

export const updateSong = (songId: SongId, changes: SongChanges) =>
  Effect.gen(function* () {
    const store = yield* Store
    const title =
      changes.title === undefined
        ? undefined
        : yield* requireTitle(changes.title, 'A song')

    if (changes.primaryTakeId !== undefined) {
      const primaryTakeId = changes.primaryTakeId
      const takes = yield* store.takesForSong(songId)
      if (!Array.some(takes, take => take.id === primaryTakeId)) {
        return yield* new Invalid({
          message: 'The primary take must belong to this song.',
        })
      }
    }
    if (changes.maybeAlbumId !== undefined) {
      const maybeAlbumId = changes.maybeAlbumId
      if (Option.isSome(maybeAlbumId)) {
        yield* orNotFound('album')(store.findAlbum(maybeAlbumId.value))
      }
    }

    return yield* orNotFound('song')(
      store.updateSong(songId, {
        ...(title === undefined ? {} : { title }),
        ...(changes.status === undefined ? {} : { status: changes.status }),
        ...(changes.maybeAlbumId === undefined
          ? {}
          : { maybeAlbumId: changes.maybeAlbumId }),
        ...(changes.primaryTakeId === undefined
          ? {}
          : { primaryTakeId: changes.primaryTakeId }),
      }),
    )
  })

export const deleteSong = (songId: SongId) =>
  Effect.gen(function* () {
    const store = yield* Store
    if (!(yield* store.deleteSong(songId))) {
      return yield* new NotFound({ resource: 'song' })
    }
  })

// LYRICS

export const saveLyrics = (songId: SongId, body: string) =>
  Effect.gen(function* () {
    const store = yield* Store
    yield* orNotFound('song')(store.findSong(songId))
    return yield* store.saveLyrics(songId, body)
  })

// TAKES

export const findTake = (takeId: TakeId) =>
  orNotFound('take')(Store.use(store => store.findTake(takeId)))

export const labelTake = (takeId: TakeId, maybeLabel: Option.Option<string>) =>
  Effect.gen(function* () {
    const store = yield* Store
    return yield* orNotFound('take')(
      store.labelTake(
        takeId,
        Option.filter(Option.map(maybeLabel, String.trim), String.isNonEmpty),
      ),
    )
  })

export const deleteTake = (takeId: TakeId) =>
  Effect.gen(function* () {
    const store = yield* Store
    if (!(yield* store.deleteTake(takeId))) {
      return yield* new NotFound({ resource: 'take' })
    }
  })

// TAKE AUDIO

export const MAX_UPLOAD_BYTES = 95 * 1024 * 1024

export class UploadRejected extends Data.TaggedError('UploadRejected')<{
  readonly status: 400 | 413 | 415 | 502
  readonly message: string
}> {}

export const tooLarge = new UploadRejected({
  status: 413,
  message: 'Audio files are limited to 95 MB.',
})

const PLAYABLE_VIDEO_CONTAINERS = ['video/webm', 'video/mp4']

// The audio MIME type of a Content-Type header, without its parameters.
export const audioMimeType = (
  contentType: string | null | undefined,
): Option.Option<string> =>
  Option.filter(
    Option.map(Option.fromNullishOr(contentType), value =>
      String.trim(value.split(';')[0] ?? '').toLowerCase(),
    ),
    value =>
      value.startsWith('audio/') || PLAYABLE_VIDEO_CONTAINERS.includes(value),
  )

const MIME_TYPE_BY_EXTENSION: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  webm: 'audio/webm',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
}

export const audioMimeTypeFromPath = (path: string): Option.Option<string> =>
  Option.fromUndefinedOr(
    MIME_TYPE_BY_EXTENSION[
      (/\.([a-z0-9]+)$/i.exec(path)?.[1] ?? '').toLowerCase()
    ],
  )

export interface TakeUpload {
  readonly maybeSongId: Option.Option<SongId>
  readonly maybeTitle: Option.Option<string>
  readonly mimeType: string | null | undefined
  readonly audio: ArrayBuffer | Uint8Array
  readonly source: TakeSource
  readonly maybeDurationMs: Option.Option<number>
  readonly maybeLabel: Option.Option<string>
}

// Stores a new take. It goes to `maybeSongId` when given, otherwise to a new
// song titled `maybeTitle` (or "Untitled idea"). The song's first take becomes
// its primary take.
export const addTake = (upload: TakeUpload) =>
  Effect.gen(function* () {
    const env = yield* Env
    const store = yield* Store

    const maybeMimeType = audioMimeType(upload.mimeType)
    if (Option.isNone(maybeMimeType)) {
      return yield* new UploadRejected({
        status: 415,
        message: 'Send an audio file (audio/* content type).',
      })
    }
    if (upload.audio.byteLength === 0) {
      return yield* new UploadRejected({
        status: 400,
        message: 'The audio file is empty.',
      })
    }
    if (upload.audio.byteLength > MAX_UPLOAD_BYTES) {
      return yield* tooLarge
    }

    const song = yield* Option.match(upload.maybeSongId, {
      onSome: songId => orNotFound('song')(store.findSong(songId)),
      onNone: () => {
        const title = String.trim(Option.getOrElse(upload.maybeTitle, () => ''))
        return store.createSong(String.isEmpty(title) ? 'Untitled idea' : title)
      },
    })

    const takeId = TakeId.make(crypto.randomUUID())
    const audioKey = `takes/${song.id}/${takeId}`
    const audio = playableAudio(
      maybeMimeType.value,
      upload.audio instanceof Uint8Array
        ? upload.audio
        : new Uint8Array(upload.audio),
    )
    yield* Effect.promise(() =>
      env.AUDIO.put(audioKey, audio.bytes, {
        httpMetadata: { contentType: maybeMimeType.value },
        customMetadata: playbackMetadata,
      }),
    )

    const take = yield* store.addTake({
      takeId,
      songId: song.id,
      source: upload.source,
      mimeType: maybeMimeType.value,
      sizeBytes: audio.bytes.byteLength,
      maybeDurationMs: Option.orElse(
        Option.map(upload.maybeDurationMs, Math.round),
        () => audio.maybeDurationMs,
      ),
      maybeLabel: Option.filter(
        Option.map(upload.maybeLabel, String.trim),
        String.isNonEmpty,
      ),
      audioKey,
    })
    const updatedSong = yield* store.findSong(song.id)
    const uploaded: UploadedTake = {
      song: Option.getOrElse(updatedSong, () => song),
      take,
    }
    return uploaded
  })

// ALBUMS

export const createAlbum = (title: string) =>
  Effect.gen(function* () {
    const store = yield* Store
    return yield* store.createAlbum(yield* requireTitle(title, 'An album'))
  })

export const renameAlbum = (albumId: AlbumId, title: string) =>
  Effect.gen(function* () {
    const store = yield* Store
    const trimmed = yield* requireTitle(title, 'An album')
    return yield* orNotFound('album')(store.renameAlbum(albumId, trimmed))
  })

// PROFILE

export const profile = Store.use(store => store.profile)

export const updateProfile = (next: Profile) =>
  Effect.gen(function* () {
    const store = yield* Store
    const name = String.trim(next.name)
    if (String.isEmpty(name)) {
      return yield* new Invalid({
        message: 'Your artist name cannot be empty.',
      })
    }
    return yield* store.saveProfile({
      name,
      tagline: String.trim(next.tagline),
    })
  })

// RECORDER

export const recorderSettings = Store.use(store => store.recorderSettings)

export const updateRecorderSettings = (next: RecorderSettings) =>
  Effect.gen(function* () {
    const store = yield* Store
    const { countInSeconds } = next
    if (
      !Number.isInteger(countInSeconds) ||
      countInSeconds < 0 ||
      countInSeconds > MAX_COUNT_IN_SECONDS
    ) {
      return yield* new Invalid({
        message: `The count-in is a whole number of seconds from 0 to ${MAX_COUNT_IN_SECONDS}.`,
      })
    }
    return yield* store.saveRecorderSettings({ countInSeconds })
  })

// FANS

export const listFans = Store.use(store => store.listFans)

// PUBLIC CATALOG

const toPublicTrack = (
  song: Song,
  takes: ReadonlyArray<Take>,
): Option.Option<PublicTrackType> => {
  if (song.status === 'Private') {
    return Option.none()
  }
  if (song.status === 'Shadow') {
    return Option.some(
      PublicTrack.ComingSoon({ songId: song.id, title: song.title }),
    )
  }
  return Option.flatMap(song.maybePrimaryTakeId, primaryTakeId =>
    Option.map(
      Array.findFirst(takes, take => take.id === primaryTakeId),
      take =>
        PublicTrack.Playable({
          songId: song.id,
          takeId: take.id,
          title: song.title,
          maybeDurationMs: take.maybeDurationMs,
        }),
    ),
  )
}

const byTrackNumber = Order.mapInput(Order.Number, (song: Song) =>
  Option.getOrElse(song.maybeTrackNumber, () => 0),
)

const byCreatedAt = Order.mapInput(Order.Number, (song: Song) => song.createdAt)

export const catalog = Effect.gen(function* () {
  const store = yield* Store
  const [profile, songs, takes, albums] = yield* Effect.all(
    [store.profile, store.listSongs, store.listAllTakes, store.listAlbums],
    { concurrency: 'unbounded' },
  )

  const publicTracks = (candidates: ReadonlyArray<Song>) =>
    Array.getSomes(
      Array.map(candidates, song =>
        toPublicTrack(
          song,
          Array.filter(takes, take => take.songId === song.id),
        ),
      ),
    )

  const publicAlbums = Array.getSomes(
    Array.map(albums, album => {
      const tracks = publicTracks(
        Array.sort(
          Array.filter(songs, song =>
            Option.contains(song.maybeAlbumId, album.id),
          ),
          byTrackNumber,
        ),
      )
      return Array.isReadonlyArrayNonEmpty(tracks)
        ? Option.some({ album, tracks })
        : Option.none()
    }),
  )

  const singles = publicTracks(
    Array.sort(
      Array.filter(songs, song => Option.isNone(song.maybeAlbumId)),
      Order.flip(byCreatedAt),
    ),
  )

  const result: Catalog = { profile, albums: publicAlbums, singles }
  return result
})

// SONG LINKS
// NOTE: What a song link shows the public: the song to play, a teaser, or
// nothing about it while it is private.

export type SongLinkShows = 'Playable' | 'ComingSoon' | 'NotPublic'

export const songLink = (songId: SongId, origin: string) =>
  Effect.gen(function* () {
    const store = yield* Store
    const song = yield* orNotFound('song')(store.findSong(songId))
    const shows: SongLinkShows = Option.match(
      findPublicTrack(yield* catalog, songId),
      { onNone: () => 'NotPublic', onSome: track => track._tag },
    )
    return {
      songId: song.id,
      title: song.title,
      url: `${origin}${songPagePath(song.id)}`,
      shows,
    }
  })

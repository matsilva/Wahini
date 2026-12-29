import { Array, Clock, Context, Effect, Layer, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

import { photoPathPrefix } from '../shared/api'
import {
  type AgentKey,
  AgentKeyId,
  Album,
  AlbumId,
  DEFAULT_COUNT_IN_SECONDS,
  Fan,
  FanId,
  LyricVersion,
  LyricVersionId,
  MailingAddress,
  type Profile,
  ProfileLink,
  type RecorderSettings,
  ReleaseStatus,
  Song,
  SongId,
  SongWithTakes,
  Take,
  TakeId,
  TakeSource,
} from '../shared/domain'
import { Env } from './env'

// ROWS

interface SongRow {
  readonly id: string
  readonly title: string
  readonly status: ReleaseStatus
  readonly album_id: string | null
  readonly track_number: number | null
  readonly primary_take_id: string | null
  readonly created_at: number
  readonly updated_at: number
}

interface TakeRow {
  readonly id: string
  readonly song_id: string
  readonly number: number
  readonly label: string | null
  readonly source: TakeSource
  readonly mime_type: string
  readonly size_bytes: number
  readonly duration_ms: number | null
  readonly audio_key: string
  readonly created_at: number
}

interface AlbumRow {
  readonly id: string
  readonly title: string
  readonly created_at: number
}

interface LyricRow {
  readonly id: string
  readonly song_id: string
  readonly body: string
  readonly created_at: number
}

interface FanRow {
  readonly id: string
  readonly username: string
  readonly full_name: string
  readonly email: string
  readonly phone: string | null
  readonly mailing_address: string | null
  readonly password_hash: string
  readonly created_at: number
}

interface ProfileRow {
  readonly name: string
  readonly tagline: string
  readonly bio: string
  readonly links: string
  readonly photo_key: string | null
}

interface SessionRow {
  readonly role: 'Artist' | 'Fan'
  readonly subject: string
  readonly expires_at: number
}

interface AgentKeyRow {
  readonly id: string
  readonly name: string
  readonly prefix: string
  readonly created_at: number
  readonly last_used_at: number | null
}

const toAgentKey = (row: AgentKeyRow): AgentKey => ({
  id: AgentKeyId.make(row.id),
  name: row.name,
  prefix: row.prefix,
  createdAt: row.created_at,
  maybeLastUsedAt: Option.fromNullOr(row.last_used_at),
})

const toSong = (row: SongRow): Song => ({
  id: SongId.make(row.id),
  title: row.title,
  status: row.status,
  maybeAlbumId: Option.map(Option.fromNullOr(row.album_id), AlbumId.make),
  maybeTrackNumber: Option.fromNullOr(row.track_number),
  maybePrimaryTakeId: Option.map(
    Option.fromNullOr(row.primary_take_id),
    TakeId.make,
  ),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const toTake = (row: TakeRow): Take => ({
  id: TakeId.make(row.id),
  songId: SongId.make(row.song_id),
  number: row.number,
  maybeLabel: Option.fromNullOr(row.label),
  source: row.source,
  mimeType: row.mime_type,
  sizeBytes: row.size_bytes,
  maybeDurationMs: Option.fromNullOr(row.duration_ms),
  createdAt: row.created_at,
})

const toAlbum = (row: AlbumRow): Album => ({
  id: AlbumId.make(row.id),
  title: row.title,
  createdAt: row.created_at,
})

const toLyricVersion = (row: LyricRow): LyricVersion => ({
  id: LyricVersionId.make(row.id),
  songId: SongId.make(row.song_id),
  body: row.body,
  createdAt: row.created_at,
})

const MailingAddressJson = Schema.fromJsonString(MailingAddress)
const decodeMailingAddress = Schema.decodeUnknownOption(MailingAddressJson)
const encodeMailingAddress = Schema.encodeSync(MailingAddressJson)

const toFan = (row: FanRow): Fan => ({
  id: FanId.make(row.id),
  username: row.username,
  fullName: row.full_name,
  email: row.email,
  maybePhone: Option.fromNullOr(row.phone),
  maybeMailingAddress: Option.flatMap(
    Option.fromNullOr(row.mailing_address),
    decodeMailingAddress,
  ),
  createdAt: row.created_at,
})

const LinksJson = Schema.fromJsonString(Schema.Array(ProfileLink))
const decodeLinks = Schema.decodeUnknownOption(LinksJson)
const encodeLinks = Schema.encodeSync(LinksJson)

// NOTE: Photos live in R2 under `photos/<id>` and are served at
// `photoPathPrefix + <id>`; a new photo always gets a new id.
export const PHOTO_KEY_PREFIX = 'photos/'

export const photoUrlForKey = (key: string): string =>
  `${photoPathPrefix}${encodeURIComponent(key.slice(PHOTO_KEY_PREFIX.length))}`

const toProfile = (row: ProfileRow): Profile => ({
  name: row.name,
  tagline: row.tagline,
  bio: row.bio,
  links: Option.getOrElse(decodeLinks(row.links), () => []),
  maybePhotoUrl: Option.map(Option.fromNullOr(row.photo_key), photoUrlForKey),
})

const newId = Effect.sync(() => crypto.randomUUID())

// INPUTS

export interface NewTake {
  readonly songId: SongId
  readonly source: TakeSource
  readonly mimeType: string
  readonly sizeBytes: number
  readonly maybeDurationMs: Option.Option<number>
  readonly maybeLabel: Option.Option<string>
  readonly audioKey: string
  readonly takeId: TakeId
}

export interface NewFan {
  readonly username: string
  readonly fullName: string
  readonly email: string
  readonly maybePhone: Option.Option<string>
  readonly maybeMailingAddress: Option.Option<MailingAddress>
  readonly passwordHash: string
}

export interface SongPatch {
  readonly title?: string
  readonly status?: ReleaseStatus
  readonly maybeAlbumId?: Option.Option<AlbumId>
  readonly primaryTakeId?: TakeId
}

export interface ProfileFields {
  readonly name: string
  readonly tagline: string
  readonly bio: string
  readonly links: ReadonlyArray<ProfileLink>
}

export interface NewAgentKey {
  readonly name: string
  readonly prefix: string
  readonly tokenHash: string
}

export interface StoredTake {
  readonly take: Take
  readonly audioKey: string
  readonly song: Song
}

// SERVICE

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const env = yield* Env

  const orDie = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.orDie(effect)

  const findSong = (songId: SongId) =>
    sql<SongRow>`SELECT * FROM songs WHERE id = ${songId}`.pipe(
      orDie,
      Effect.map(rows => Option.map(Array.head(rows), toSong)),
    )

  const listSongs =
    sql<SongRow>`SELECT * FROM songs ORDER BY updated_at DESC`.pipe(
      orDie,
      Effect.map(Array.map(toSong)),
    )

  const listAllTakes =
    sql<TakeRow>`SELECT * FROM takes ORDER BY number ASC`.pipe(
      orDie,
      Effect.map(Array.map(toTake)),
    )

  const takesForSong = (songId: SongId) =>
    sql<TakeRow>`SELECT * FROM takes WHERE song_id = ${songId} ORDER BY number ASC`.pipe(
      orDie,
      Effect.map(Array.map(toTake)),
    )

  const listAlbums =
    sql<AlbumRow>`SELECT * FROM albums ORDER BY created_at DESC`.pipe(
      orDie,
      Effect.map(Array.map(toAlbum)),
    )

  const findAlbum = (albumId: AlbumId) =>
    sql<AlbumRow>`SELECT * FROM albums WHERE id = ${albumId}`.pipe(
      orDie,
      Effect.map(rows => Option.map(Array.head(rows), toAlbum)),
    )

  const library = Effect.gen(function* () {
    const [songs, takes, albums] = yield* Effect.all(
      [listSongs, listAllTakes, listAlbums],
      { concurrency: 'unbounded' },
    )
    const songsWithTakes: ReadonlyArray<SongWithTakes> = Array.map(
      songs,
      song => ({
        song,
        takes: Array.filter(takes, take => take.songId === song.id),
      }),
    )
    return { songs: songsWithTakes, albums }
  })

  const createSong = (title: string) =>
    Effect.gen(function* () {
      const id = yield* newId
      const now = yield* Clock.currentTimeMillis
      const rows = yield* sql<SongRow>`
        INSERT INTO songs (id, title, status, created_at, updated_at)
        VALUES (${id}, ${title}, 'Private', ${now}, ${now})
        RETURNING *
      `.pipe(orDie)
      return toSong(rows[0]!)
    })

  const nextTrackNumber = (albumId: AlbumId) =>
    sql<{ readonly next: number }>`
      SELECT COALESCE(MAX(track_number), 0) + 1 AS next FROM songs WHERE album_id = ${albumId}
    `.pipe(
      orDie,
      Effect.map(rows => rows[0]?.next ?? 1),
    )

  const updateSong = (songId: SongId, patch: SongPatch) =>
    Effect.gen(function* () {
      const maybeSong = yield* findSong(songId)
      if (Option.isNone(maybeSong)) {
        return Option.none<Song>()
      }
      const current = maybeSong.value
      const now = yield* Clock.currentTimeMillis

      const albumChange = yield* Option.match(
        Option.fromUndefinedOr(patch.maybeAlbumId),
        {
          onNone: () =>
            Effect.succeed({
              albumId: Option.getOrNull(current.maybeAlbumId),
              trackNumber: Option.getOrNull(current.maybeTrackNumber),
            }),
          onSome: maybeAlbumId =>
            Option.match(maybeAlbumId, {
              onNone: () => Effect.succeed(placement(null, null)),
              onSome: albumId =>
                Option.contains(current.maybeAlbumId, albumId)
                  ? Effect.succeed(
                      placement(
                        albumId,
                        Option.getOrNull(current.maybeTrackNumber),
                      ),
                    )
                  : nextTrackNumber(albumId).pipe(
                      Effect.map(trackNumber =>
                        placement(albumId, trackNumber),
                      ),
                    ),
            }),
        },
      )

      const rows = yield* sql<SongRow>`
        UPDATE songs SET
          title = ${patch.title ?? current.title},
          status = ${patch.status ?? current.status},
          album_id = ${albumChange.albumId},
          track_number = ${albumChange.trackNumber},
          primary_take_id = ${patch.primaryTakeId ?? Option.getOrNull(current.maybePrimaryTakeId)},
          updated_at = ${now}
        WHERE id = ${songId}
        RETURNING *
      `.pipe(orDie)
      return Option.map(Array.head(rows), toSong)
    })

  const touchSong = (songId: SongId) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap(
        now => sql`UPDATE songs SET updated_at = ${now} WHERE id = ${songId}`,
      ),
      orDie,
    )

  const deleteSong = (songId: SongId) =>
    Effect.gen(function* () {
      const keys = yield* sql<{ readonly audio_key: string }>`
        SELECT audio_key FROM takes WHERE song_id = ${songId}
      `.pipe(orDie)
      const deleted = yield* sql<{ readonly id: string }>`
        DELETE FROM songs WHERE id = ${songId} RETURNING id
      `.pipe(orDie)
      if (Array.isReadonlyArrayNonEmpty(keys)) {
        yield* Effect.promise(() =>
          env.AUDIO.delete(Array.map(keys, row => row.audio_key)),
        )
      }
      return Array.isReadonlyArrayNonEmpty(deleted)
    })

  const addTake = (input: NewTake) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const rows = yield* sql<TakeRow>`
        INSERT INTO takes (id, song_id, number, label, source, mime_type, size_bytes, duration_ms, audio_key, created_at)
        VALUES (
          ${input.takeId},
          ${input.songId},
          (SELECT COALESCE(MAX(number), 0) + 1 FROM takes WHERE song_id = ${input.songId}),
          ${Option.getOrNull(input.maybeLabel)},
          ${input.source},
          ${input.mimeType},
          ${input.sizeBytes},
          ${Option.getOrNull(input.maybeDurationMs)},
          ${input.audioKey},
          ${now}
        )
        RETURNING *
      `.pipe(orDie)
      yield* sql`
        UPDATE songs SET
          primary_take_id = COALESCE(primary_take_id, ${input.takeId}),
          updated_at = ${now}
        WHERE id = ${input.songId}
      `.pipe(orDie)
      return toTake(rows[0]!)
    })

  const findTake = (takeId: TakeId) =>
    Effect.gen(function* () {
      const rows =
        yield* sql<TakeRow>`SELECT * FROM takes WHERE id = ${takeId}`.pipe(
          orDie,
        )
      const maybeRow = Array.head(rows)
      if (Option.isNone(maybeRow)) {
        return Option.none<StoredTake>()
      }
      const take = toTake(maybeRow.value)
      const maybeSong = yield* findSong(take.songId)
      return Option.map(maybeSong, song => ({
        take,
        song,
        audioKey: maybeRow.value.audio_key,
      }))
    })

  const labelTake = (takeId: TakeId, maybeLabel: Option.Option<string>) =>
    sql<TakeRow>`
      UPDATE takes SET label = ${Option.getOrNull(maybeLabel)} WHERE id = ${takeId} RETURNING *
    `.pipe(
      orDie,
      Effect.map(rows => Option.map(Array.head(rows), toTake)),
    )

  // After a take's audio is rewritten in place (see playableAudio.ts). A
  // duration already on record is kept.
  const replaceTakeAudio = (
    takeId: TakeId,
    sizeBytes: number,
    maybeDurationMs: Option.Option<number>,
  ) =>
    sql`
      UPDATE takes SET
        size_bytes = ${sizeBytes},
        duration_ms = COALESCE(duration_ms, ${Option.getOrNull(maybeDurationMs)})
      WHERE id = ${takeId}
    `.pipe(orDie, Effect.asVoid)

  const deleteTake = (takeId: TakeId) =>
    Effect.gen(function* () {
      const maybeStored = yield* findTake(takeId)
      if (Option.isNone(maybeStored)) {
        return false
      }
      const { song, audioKey } = maybeStored.value
      yield* sql`DELETE FROM takes WHERE id = ${takeId}`.pipe(orDie)
      if (Option.contains(song.maybePrimaryTakeId, takeId)) {
        yield* sql`
          UPDATE songs SET primary_take_id = (
            SELECT id FROM takes WHERE song_id = ${song.id} ORDER BY number DESC LIMIT 1
          ) WHERE id = ${song.id}
        `.pipe(orDie)
      }
      yield* touchSong(song.id)
      yield* Effect.promise(() => env.AUDIO.delete(audioKey))
      return true
    })

  const lyricVersions = (songId: SongId) =>
    sql<LyricRow>`
      SELECT * FROM lyric_versions WHERE song_id = ${songId} ORDER BY created_at DESC
    `.pipe(orDie, Effect.map(Array.map(toLyricVersion)))

  const saveLyrics = (songId: SongId, body: string) =>
    Effect.gen(function* () {
      const id = yield* newId
      const now = yield* Clock.currentTimeMillis
      const rows = yield* sql<LyricRow>`
        INSERT INTO lyric_versions (id, song_id, body, created_at)
        VALUES (${id}, ${songId}, ${body}, ${now})
        RETURNING *
      `.pipe(orDie)
      yield* touchSong(songId)
      return toLyricVersion(rows[0]!)
    })

  const createAlbum = (title: string) =>
    Effect.gen(function* () {
      const id = yield* newId
      const now = yield* Clock.currentTimeMillis
      const rows = yield* sql<AlbumRow>`
        INSERT INTO albums (id, title, created_at) VALUES (${id}, ${title}, ${now}) RETURNING *
      `.pipe(orDie)
      return toAlbum(rows[0]!)
    })

  const renameAlbum = (albumId: AlbumId, title: string) =>
    sql<AlbumRow>`
      UPDATE albums SET title = ${title} WHERE id = ${albumId} RETURNING *
    `.pipe(
      orDie,
      Effect.map(rows => Option.map(Array.head(rows), toAlbum)),
    )

  const profileRow = sql<ProfileRow>`
    SELECT name, tagline, bio, links, photo_key FROM profile WHERE id = 1
  `.pipe(orDie, Effect.map(Array.head))

  const profile = Effect.map(profileRow, (maybeRow): Profile =>
    Option.match(maybeRow, {
      onNone: () => ({
        name: env.ARTIST_NAME,
        tagline: '',
        bio: '',
        links: [],
        maybePhotoUrl: Option.none(),
      }),
      onSome: toProfile,
    }),
  )

  const photoKey = Effect.map(profileRow, maybeRow =>
    Option.flatMap(maybeRow, row => Option.fromNullOr(row.photo_key)),
  )

  const saveProfile = (next: ProfileFields) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* sql`
        INSERT INTO profile (id, name, tagline, bio, links, updated_at)
        VALUES (1, ${next.name}, ${next.tagline}, ${next.bio}, ${encodeLinks(next.links)}, ${now})
        ON CONFLICT (id) DO UPDATE SET
          name = excluded.name, tagline = excluded.tagline, bio = excluded.bio,
          links = excluded.links, updated_at = excluded.updated_at
      `.pipe(orDie)
      return yield* profile
    })

  // NOTE: Before the artist first saves their profile there is no row; the
  // photo then starts one with the deploy's ARTIST_NAME, which is what the
  // public page already shows.
  const savePhotoKey = (maybeKey: Option.Option<string>) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* sql`
        INSERT INTO profile (id, name, photo_key, updated_at)
        VALUES (1, ${env.ARTIST_NAME}, ${Option.getOrNull(maybeKey)}, ${now})
        ON CONFLICT (id) DO UPDATE SET
          photo_key = excluded.photo_key, updated_at = excluded.updated_at
      `.pipe(orDie)
      return yield* profile
    })

  // NOTE: An artist who never changed the count-in has no row, so a new
  // default in a later release reaches them too.
  const COUNT_IN_SETTING = 'recorder.count_in_seconds'

  const recorderSettings = sql<{ readonly value: string }>`
    SELECT value FROM settings WHERE key = ${COUNT_IN_SETTING}
  `.pipe(
    orDie,
    Effect.map((rows): RecorderSettings => ({
      countInSeconds: Option.getOrElse(
        Option.filter(
          Option.map(Array.head(rows), row => Number(row.value)),
          Number.isInteger,
        ),
        () => DEFAULT_COUNT_IN_SECONDS,
      ),
    })),
  )

  const saveRecorderSettings = (next: RecorderSettings) =>
    sql`
      INSERT INTO settings (key, value) VALUES (${COUNT_IN_SETTING}, ${String(next.countInSeconds)})
      ON CONFLICT (key) DO UPDATE SET value = excluded.value
    `.pipe(orDie, Effect.as(next))

  const findFanByUsername = (username: string) =>
    sql<FanRow>`SELECT * FROM fans WHERE username = ${username}`.pipe(
      orDie,
      Effect.map(Array.head),
    )

  const findFanById = (fanId: string) =>
    sql<FanRow>`SELECT * FROM fans WHERE id = ${fanId}`.pipe(
      orDie,
      Effect.map(rows => Option.map(Array.head(rows), toFan)),
    )

  const fanIdentityTaken = (username: string, email: string) =>
    sql<{ readonly id: string }>`
      SELECT id FROM fans WHERE username = ${username} OR email = ${email} LIMIT 1
    `.pipe(orDie, Effect.map(Array.isReadonlyArrayNonEmpty))

  const createFan = (input: NewFan) =>
    Effect.gen(function* () {
      const id = yield* newId
      const now = yield* Clock.currentTimeMillis
      const rows = yield* sql<FanRow>`
        INSERT INTO fans (id, username, full_name, email, phone, mailing_address, password_hash, created_at)
        VALUES (
          ${id},
          ${input.username},
          ${input.fullName},
          ${input.email},
          ${Option.getOrNull(input.maybePhone)},
          ${Option.getOrNull(Option.map(input.maybeMailingAddress, encodeMailingAddress))},
          ${input.passwordHash},
          ${now}
        )
        RETURNING *
      `.pipe(orDie)
      return toFan(rows[0]!)
    })

  const listFans =
    sql<FanRow>`SELECT * FROM fans ORDER BY created_at DESC`.pipe(
      orDie,
      Effect.map(Array.map(toFan)),
    )

  const createSession = (
    tokenHash: string,
    role: 'Artist' | 'Fan',
    subject: string,
    expiresAt: number,
  ) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap(
        now => sql`
          INSERT INTO sessions (token_hash, role, subject, expires_at, created_at)
          VALUES (${tokenHash}, ${role}, ${subject}, ${expiresAt}, ${now})
        `,
      ),
      orDie,
    )

  const findSession = (tokenHash: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const rows = yield* sql<SessionRow>`
        SELECT role, subject, expires_at FROM sessions
        WHERE token_hash = ${tokenHash} AND expires_at > ${now}
      `.pipe(orDie)
      return Array.head(rows)
    })

  const deleteSession = (tokenHash: string) =>
    sql`DELETE FROM sessions WHERE token_hash = ${tokenHash}`.pipe(
      orDie,
      Effect.asVoid,
    )

  const pruneSessions = Clock.currentTimeMillis.pipe(
    Effect.flatMap(now => sql`DELETE FROM sessions WHERE expires_at <= ${now}`),
    orDie,
    Effect.asVoid,
  )

  // The newest lyric version of every song whose current lyrics are not blank.
  const songIdsWithLyrics = sql<{ readonly song_id: string }>`
    SELECT song_id FROM lyric_versions AS latest
    WHERE created_at = (
      SELECT MAX(created_at) FROM lyric_versions WHERE song_id = latest.song_id
    ) AND TRIM(body) <> ''
  `.pipe(
    orDie,
    Effect.map(
      rows => new Set(Array.map(rows, row => SongId.make(row.song_id))),
    ),
  )

  const listAgentKeys = sql<AgentKeyRow>`
    SELECT id, name, prefix, created_at, last_used_at FROM agent_keys
    ORDER BY created_at DESC
  `.pipe(orDie, Effect.map(Array.map(toAgentKey)))

  const createAgentKey = (input: NewAgentKey) =>
    Effect.gen(function* () {
      const id = yield* newId
      const now = yield* Clock.currentTimeMillis
      const rows = yield* sql<AgentKeyRow>`
        INSERT INTO agent_keys (id, name, prefix, token_hash, created_at)
        VALUES (${id}, ${input.name}, ${input.prefix}, ${input.tokenHash}, ${now})
        RETURNING id, name, prefix, created_at, last_used_at
      `.pipe(orDie)
      return toAgentKey(rows[0]!)
    })

  const deleteAgentKey = (agentKeyId: AgentKeyId) =>
    sql<{ readonly id: string }>`
      DELETE FROM agent_keys WHERE id = ${agentKeyId} RETURNING id
    `.pipe(orDie, Effect.map(Array.isReadonlyArrayNonEmpty))

  const findAgentKeyByHash = (tokenHash: string) =>
    sql<AgentKeyRow>`
      SELECT id, name, prefix, created_at, last_used_at FROM agent_keys
      WHERE token_hash = ${tokenHash}
    `.pipe(
      orDie,
      Effect.map(rows => Option.map(Array.head(rows), toAgentKey)),
    )

  const touchAgentKey = (agentKeyId: AgentKeyId, now: number) =>
    sql`UPDATE agent_keys SET last_used_at = ${now} WHERE id = ${agentKeyId}`.pipe(
      orDie,
      Effect.asVoid,
    )

  // Returns the stored value for `key`, storing `makeInitial()` first when
  // there is none. Concurrent first calls agree on whichever value won.
  const settingOrInit = (key: string, makeInitial: () => string) =>
    Effect.gen(function* () {
      const select = sql<{ readonly value: string }>`
        SELECT value FROM settings WHERE key = ${key}
      `.pipe(orDie)
      const existing = yield* select
      if (existing[0] !== undefined) {
        return existing[0].value
      }
      yield* sql`
        INSERT INTO settings (key, value) VALUES (${key}, ${makeInitial()})
        ON CONFLICT (key) DO NOTHING
      `.pipe(orDie)
      const stored = yield* select
      return stored[0]!.value
    })

  return {
    library,
    listSongs,
    listAllTakes,
    listAlbums,
    findSong,
    findAlbum,
    takesForSong,
    createSong,
    updateSong,
    deleteSong,
    addTake,
    findTake,
    labelTake,
    replaceTakeAudio,
    deleteTake,
    lyricVersions,
    saveLyrics,
    createAlbum,
    renameAlbum,
    profile,
    photoKey,
    saveProfile,
    savePhotoKey,
    recorderSettings,
    saveRecorderSettings,
    findFanByUsername,
    findFanById,
    fanIdentityTaken,
    createFan,
    listFans,
    createSession,
    findSession,
    deleteSession,
    pruneSessions,
    songIdsWithLyrics,
    listAgentKeys,
    createAgentKey,
    deleteAgentKey,
    findAgentKeyByHash,
    touchAgentKey,
    settingOrInit,
  }
})

interface AlbumPlacement {
  readonly albumId: string | null
  readonly trackNumber: number | null
}

const placement = (
  albumId: string | null,
  trackNumber: number | null,
): AlbumPlacement => ({ albumId, trackNumber })

export class Store extends Context.Service<
  Store,
  Effect.Success<typeof make>
>()('audetic-takes/worker/Store') {
  static readonly layer = Layer.effect(Store, make)
}

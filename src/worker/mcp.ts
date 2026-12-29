// The MCP server at `mcpPath`. Every tool calls the same functions as the JSON
// API (see ./studio.ts), so an agent can do exactly what the artist can do in
// the app. Requests must carry an agent key: `Authorization: Bearer aud_...`.

import {
  Array,
  Duration,
  Effect,
  Layer,
  Option,
  Order,
  Schema,
  String,
} from 'effect'
import { McpProtocol, McpServer, Tool, Toolkit } from 'effect/ai'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import {
  type Conflict,
  type Invalid,
  MAX_PHOTO_BYTES,
  type NotFound,
  type StudioGroup,
  UploadedTake,
  mcpPath,
} from '../shared/api'
import {
  Album,
  AlbumId,
  Catalog,
  Fan,
  LyricVersion,
  LyricVersionId,
  MAX_BIO_LENGTH,
  MAX_COUNT_IN_SECONDS,
  type Profile,
  RecorderSettings,
  ReleaseStatus,
  Song,
  SongId,
  type SongWithTakes,
  Take,
  TakeId,
  TakeSource,
} from '../shared/domain'
import {
  MAX_LINKS,
  MAX_LINK_LABEL_LENGTH,
  linkPlatform,
  linkPlatformName,
} from '../shared/links'
import { canonicalOrigin, siteDomainHostname } from '../shared/siteDomain'
import { fileExtension, takeFileName } from '../shared/takeFile'
import { AUDIO_LINK_TTL, signedAudioLink } from './audioLinks'
import { authenticateAgentKey, bearerToken } from './auth'
import { fromBase64Url } from './crypto'
import { Env } from './env'
import { Store } from './store'
import * as Studio from './studio'

// ERRORS
// NOTE: Every tool fails with ToolError. MCP returns its message to the agent
// as a tool error result (isError: true), not as a protocol error.

export class ToolError extends Schema.TaggedError<ToolError>()('ToolError', {
  message: Schema.String,
}) {}

const LOOKUP_HINTS: Record<string, string> = {
  song: ' Use list_songs to find song ids.',
  take: ' Use get_song to see a song’s takes.',
  album: ' Use list_albums to find album ids.',
  'lyric version': ' Use get_lyrics with includeHistory to see versions.',
}

const notFoundMessage = (resource: string): string =>
  `${resource.charAt(0).toUpperCase()}${resource.slice(1)} not found.${LOOKUP_HINTS[resource] ?? ''}`

const toToolError = (
  error: NotFound | Invalid | Conflict | Studio.UploadRejected | ToolError,
): ToolError =>
  error instanceof ToolError
    ? error
    : new ToolError({
        message:
          'resource' in error ? notFoundMessage(error.resource) : error.message,
      })

const asTool = <A, R>(
  effect: Effect.Effect<
    A,
    NotFound | Invalid | Conflict | Studio.UploadRejected | ToolError,
    R
  >,
) => Effect.mapError(effect, toToolError)

// TOOL DEFINITIONS

interface Hints {
  readonly readOnly: boolean
  readonly destructive: boolean
  readonly idempotent: boolean
  readonly openWorld?: boolean
}

const READ: Hints = { readOnly: true, destructive: false, idempotent: true }
const EDIT: Hints = { readOnly: false, destructive: false, idempotent: true }
const ADD: Hints = { readOnly: false, destructive: false, idempotent: false }
const DELETE: Hints = { readOnly: false, destructive: true, idempotent: true }

const artistTool = <
  const Name extends string,
  Parameters extends Schema.Constraint,
  Success extends Schema.Constraint,
>(
  name: Name,
  options: {
    readonly description: string
    readonly parameters: Parameters
    readonly success: Success
  },
  hints: Hints,
) =>
  Tool.make(name, {
    description: options.description,
    parameters: options.parameters,
    success: options.success,
    failure: ToolError,
    dependencies: [Store, Env, HttpServerRequest.HttpServerRequest],
  })
    .annotate(Tool.Readonly, hints.readOnly)
    .annotate(Tool.Destructive, hints.destructive)
    .annotate(Tool.Idempotent, hints.idempotent)
    .annotate(Tool.OpenWorld, hints.openWorld ?? false)

const songIdField = SongId.annotate({
  description: 'The song id, from list_songs or create_song.',
})
const takeIdField = TakeId.annotate({
  description: 'The take id, from get_song or list_songs.',
})
const albumIdField = AlbumId.annotate({
  description: 'The album id, from list_albums or create_album.',
})

const NewTakeFields = {
  songId: Schema.optionalKey(
    SongId.annotate({
      description:
        'Add the take to this existing song. Omit to create a new song for it.',
    }),
  ),
  title: Schema.optionalKey(
    Schema.String.annotate({
      description:
        'Title of the new song to create when songId is omitted. Defaults to "Untitled idea".',
    }),
  ),
  label: Schema.optionalKey(
    Schema.String.annotate({
      description: 'Optional short label for the take, such as "acoustic".',
    }),
  ),
  durationMs: Schema.optionalKey(
    Schema.Number.annotate({
      description: 'Length of the recording in milliseconds, if known.',
    }),
  ),
  source: Schema.optionalKey(
    TakeSource.annotate({
      description:
        'How the audio was made: "Recording" (recorded live) or "Upload" (an existing file). Defaults to "Upload".',
    }),
  ),
}

const SongSummary = Schema.Struct({
  songId: SongId,
  title: Schema.String,
  status: ReleaseStatus,
  albumId: Schema.NullOr(AlbumId),
  albumTitle: Schema.NullOr(Schema.String),
  trackNumber: Schema.NullOr(Schema.Number),
  primaryTakeId: Schema.NullOr(TakeId),
  primaryTakeNumber: Schema.NullOr(Schema.Number),
  takeCount: Schema.Number,
  hasLyrics: Schema.Boolean,
  updatedAt: Schema.Number,
})
type SongSummary = typeof SongSummary.Type

const LyricVersionSummary = Schema.Struct({
  id: LyricVersionId,
  createdAt: Schema.Number,
  characters: Schema.Number,
  firstLine: Schema.String,
})

const SongOverview = Schema.Struct({
  song: Song,
  album: Schema.NullOr(Album),
  takes: Schema.Array(Take),
  currentLyrics: Schema.NullOr(LyricVersion),
  lyricHistory: Schema.Array(LyricVersionSummary),
})

const LyricsResult = Schema.Struct({
  songId: SongId,
  songTitle: Schema.String,
  lyrics: Schema.NullOr(LyricVersion),
  history: Schema.optionalKey(Schema.Array(LyricVersion)),
})

const AlbumWithSongs = Schema.Struct({
  album: Album,
  songs: Schema.Array(
    Schema.Struct({
      songId: SongId,
      title: Schema.String,
      status: ReleaseStatus,
      trackNumber: Schema.NullOr(Schema.Number),
    }),
  ),
})

const AudioLinkResult = Schema.Struct({
  takeId: TakeId,
  songId: SongId,
  url: Schema.String,
  downloadUrl: Schema.String.annotate({
    description:
      'The same audio served as a file download named `fileName`, for handing to a person.',
  }),
  fileName: Schema.String,
  expiresAt: Schema.Number,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
})

const DeletedSong = Schema.Struct({ deletedSongId: SongId })
const DeletedTake = Schema.Struct({ deletedTakeId: TakeId, song: Song })

const ListSongs = artistTool(
  'list_songs',
  {
    description:
      'List the artist’s songs, newest activity first, with release status, album, primary take, take count and whether they have lyrics. Filter with `query` (case-insensitive title substring), `albumId`, `status`, or `singlesOnly` (songs on no album).',
    parameters: Schema.Struct({
      query: Schema.optionalKey(
        Schema.String.annotate({
          description: 'Only songs whose title contains this text.',
        }),
      ),
      albumId: Schema.optionalKey(
        AlbumId.annotate({ description: 'Only songs on this album.' }),
      ),
      status: Schema.optionalKey(
        ReleaseStatus.annotate({
          description: 'Only songs with this release status.',
        }),
      ),
      singlesOnly: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: 'Only songs that are not on any album.',
        }),
      ),
    }),
    success: Schema.Struct({ songs: Schema.Array(SongSummary) }),
  },
  READ,
)

const GetSong = artistTool(
  'get_song',
  {
    description:
      'Everything about one song: its details, album, every take (numbered, with which one is primary), the current lyrics in full, and a summary of every lyric version, newest first (fetch one in full with get_lyrics).',
    parameters: Schema.Struct({ songId: songIdField }),
    success: SongOverview,
  },
  READ,
)

const GetLyrics = artistTool(
  'get_lyrics',
  {
    description:
      'The current lyrics of a song (null if it has none). Pass `versionId` for a specific earlier version, or `includeHistory: true` to also get every version in full, newest first.',
    parameters: Schema.Struct({
      songId: songIdField,
      versionId: Schema.optionalKey(
        LyricVersionId.annotate({
          description: 'A lyric version id from get_song or the history.',
        }),
      ),
      includeHistory: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: 'Also return every lyric version, newest first.',
        }),
      ),
    }),
    success: LyricsResult,
  },
  READ,
)

const SaveLyrics = artistTool(
  'save_lyrics',
  {
    description:
      'Save new lyrics for a song. `body` replaces the whole text, so send the complete lyrics, not a fragment. Saving adds a new version; earlier versions stay in the history and are never changed.',
    parameters: Schema.Struct({
      songId: songIdField,
      body: Schema.String.annotate({
        description: 'The complete lyrics, plain text with line breaks.',
      }),
    }),
    success: LyricVersion,
  },
  ADD,
)

const CreateSong = artistTool(
  'create_song',
  {
    description:
      'Create a new, empty song (Private, no album, no takes). Add audio with add_take_from_url or add_take_from_base64, which can also create the song for you.',
    parameters: Schema.Struct({
      title: Schema.String.annotate({ description: 'The song title.' }),
    }),
    success: Song,
  },
  ADD,
)

const UpdateSong = artistTool(
  'update_song',
  {
    description:
      'Change a song. Send only the fields to change: `title`; `status` (Private, Shadow = listed publicly as "coming soon" but not playable, Released = public can play its primary take); `albumId` (an album id to move it there as the last track, or null to make it a single); `primaryTakeId` (a take of this song).',
    parameters: Schema.Struct({
      songId: songIdField,
      title: Schema.optionalKey(
        Schema.String.annotate({ description: 'New title.' }),
      ),
      status: Schema.optionalKey(
        ReleaseStatus.annotate({ description: 'New release status.' }),
      ),
      albumId: Schema.optionalKey(
        Schema.NullOr(AlbumId).annotate({
          description: 'Album to put the song on, or null to remove it.',
        }),
      ),
      primaryTakeId: Schema.optionalKey(
        TakeId.annotate({
          description: 'The take that represents the song.',
        }),
      ),
    }),
    success: Song,
  },
  EDIT,
)

const DeleteSong = artistTool(
  'delete_song',
  {
    description:
      'Permanently delete a song with all its takes (audio included) and lyric history. This cannot be undone.',
    parameters: Schema.Struct({ songId: songIdField }),
    success: DeletedSong,
  },
  DELETE,
)

const SetPrimaryTake = artistTool(
  'set_primary_take',
  {
    description:
      'Make a take the primary take of its song: the one that plays in playlists and, once the song is Released, on the public page.',
    parameters: Schema.Struct({ takeId: takeIdField }),
    success: Song,
  },
  EDIT,
)

const LabelTake = artistTool(
  'label_take',
  {
    description:
      'Set or clear a take’s label, a short note such as "demo" or "final mix". Takes are otherwise known by number (TK 01, TK 02, ...).',
    parameters: Schema.Struct({
      takeId: takeIdField,
      label: Schema.NullOr(Schema.String).annotate({
        description: 'The new label, or null to clear it.',
      }),
    }),
    success: Take,
  },
  EDIT,
)

const DeleteTake = artistTool(
  'delete_take',
  {
    description:
      'Permanently delete a take and its audio. If it was the primary take, the newest remaining take becomes primary. Returns the updated song.',
    parameters: Schema.Struct({ takeId: takeIdField }),
    success: DeletedTake,
  },
  DELETE,
)

const AddTakeFromUrl = artistTool(
  'add_take_from_url',
  {
    description: `Download audio from a public http(s) URL and add it as a new take, either to \`songId\` or to a new song titled \`title\`. The URL must serve audio (an audio/* content type or a known audio file extension such as .mp3, .wav, .m4a, .flac, .ogg) of at most ${Studio.MAX_UPLOAD_BYTES / 1024 / 1024} MB. A song's first take becomes its primary take.`,
    parameters: Schema.Struct({
      url: Schema.String.annotate({
        description: 'An http:// or https:// URL that serves the audio file.',
      }),
      ...NewTakeFields,
    }),
    success: UploadedTake,
  },
  { ...ADD, openWorld: true },
)

const MAX_BASE64_BYTES = 10 * 1024 * 1024

const AddTakeFromBase64 = artistTool(
  'add_take_from_base64',
  {
    description: `Add a short clip, sent inline as base64, as a new take, either to \`songId\` or to a new song titled \`title\`. At most ${MAX_BASE64_BYTES / 1024 / 1024} MB of audio; use add_take_from_url or POST /api/takes for larger files. A song's first take becomes its primary take.`,
    parameters: Schema.Struct({
      audioBase64: Schema.String.annotate({
        description:
          'The audio file bytes, base64 encoded. A data: URL prefix is accepted.',
      }),
      mimeType: Schema.String.annotate({
        description:
          'The audio type, such as audio/wav, audio/mpeg or audio/mp4.',
      }),
      ...NewTakeFields,
    }),
    success: UploadedTake,
  },
  ADD,
)

const GetTakeAudioLink = artistTool(
  'get_take_audio_link',
  {
    description: `Get a URL to play a take's audio and a \`downloadUrl\` that saves it as a file named "Song Title - TK 03 (label).ext". The URLs need no Authorization header and expire after ${Duration.toHours(AUDIO_LINK_TTL)} hour; they support HTTP range requests. The audio is the take's original format (often WebM/Opus for browser recordings, which phone and social apps may not import; the Audetic Takes app converts those to WAV when the artist downloads from the song page).`,
    parameters: Schema.Struct({ takeId: takeIdField }),
    success: AudioLinkResult,
  },
  READ,
)

const ListAlbums = artistTool(
  'list_albums',
  {
    description:
      'List the artist’s albums, newest first, each with its songs in track order.',
    parameters: Tool.EmptyParams,
    success: Schema.Struct({ albums: Schema.Array(AlbumWithSongs) }),
  },
  READ,
)

const CreateAlbum = artistTool(
  'create_album',
  {
    description:
      'Create an empty album. Put songs on it with update_song and `albumId`.',
    parameters: Schema.Struct({
      title: Schema.String.annotate({ description: 'The album title.' }),
    }),
    success: Album,
  },
  ADD,
)

const RenameAlbum = artistTool(
  'rename_album',
  {
    description: 'Change an album’s title.',
    parameters: Schema.Struct({
      albumId: albumIdField,
      title: Schema.String.annotate({ description: 'The new title.' }),
    }),
    success: Album,
  },
  EDIT,
)

const ProfileLinkResult = Schema.Struct({
  label: Schema.String,
  url: Schema.String,
  platform: Schema.String.annotate({
    description:
      'What the URL points at, read from its hostname: Instagram, TikTok, YouTube, Spotify, Apple Music, Bandcamp, SoundCloud, Facebook, Email or Website. The public page shows that platform’s icon.',
  }),
})

const ProfileResult = Schema.Struct({
  name: Schema.String,
  tagline: Schema.String,
  bio: Schema.String,
  links: Schema.Array(ProfileLinkResult),
  photoUrl: Schema.NullOr(Schema.String).annotate({
    description: 'The band photo’s public URL, or null when there is none.',
  }),
  publicPageUrl: Schema.String,
})

const GetProfile = artistTool(
  'get_profile',
  {
    description:
      'The artist profile on the public page: the artist or band name, a one-line tagline, a short bio, links to the artist elsewhere (socials, streaming, shop, booking email) in display order, and the band photo.',
    parameters: Tool.EmptyParams,
    success: ProfileResult,
  },
  READ,
)

const UpdateProfile = artistTool(
  'update_profile',
  {
    description: `Change the artist profile. Send only the fields to change. The name cannot be empty; an empty tagline or bio clears it. \`links\` replaces the whole list, in display order (up to ${MAX_LINKS}): to add or remove one link, get_profile first and send the full new list; [] removes them all. A link's icon is picked from its URL (Instagram, TikTok, YouTube, Spotify, Apple Music, Bandcamp, SoundCloud, Facebook; an email address becomes a mailto: booking link; anything else gets a plain link icon). Set the photo with set_profile_photo_from_url or set_profile_photo_from_base64.`,
    parameters: Schema.Struct({
      name: Schema.optionalKey(
        Schema.String.annotate({ description: 'The artist or band name.' }),
      ),
      tagline: Schema.optionalKey(
        Schema.String.annotate({ description: 'A one-line tagline.' }),
      ),
      bio: Schema.optionalKey(
        Schema.String.annotate({
          description: `A short bio in plain text, a few sentences (at most ${MAX_BIO_LENGTH} characters). Shown in an About panel below the music. Line breaks are kept.`,
        }),
      ),
      links: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            label: Schema.optionalKey(
              Schema.String.annotate({
                description: `Optional name to show, at most ${MAX_LINK_LABEL_LENGTH} characters, such as "Tickets". Defaults to the platform's name.`,
              }),
            ),
            url: Schema.String.annotate({
              description:
                'A web address (https:// is added when missing) or an email address for booking.',
            }),
          }),
        ).annotate({
          description: 'The complete list of links, in display order.',
        }),
      ),
    }),
    success: ProfileResult,
  },
  EDIT,
)

const PHOTO_HINT = `JPEG, PNG or WebP, at most ${MAX_PHOTO_BYTES / 1024 / 1024} MB; about 1600 pixels on the long side is plenty. It shows in the public page's display and as the preview image when the page or a song is shared. Replaces (and deletes) the current photo.`

const PHOTO_CHANGE: Hints = {
  readOnly: false,
  destructive: true,
  idempotent: false,
}

const SetProfilePhotoFromUrl = artistTool(
  'set_profile_photo_from_url',
  {
    description: `Download an image from a public http(s) URL and make it the band photo. ${PHOTO_HINT}`,
    parameters: Schema.Struct({
      url: Schema.String.annotate({
        description: 'An http:// or https:// URL that serves the image file.',
      }),
    }),
    success: ProfileResult,
  },
  { ...PHOTO_CHANGE, openWorld: true },
)

const SetProfilePhotoFromBase64 = artistTool(
  'set_profile_photo_from_base64',
  {
    description: `Make an image, sent inline as base64, the band photo. ${PHOTO_HINT}`,
    parameters: Schema.Struct({
      imageBase64: Schema.String.annotate({
        description:
          'The image file bytes, base64 encoded. A data: URL prefix is accepted.',
      }),
    }),
    success: ProfileResult,
  },
  PHOTO_CHANGE,
)

const RemoveProfilePhoto = artistTool(
  'remove_profile_photo',
  {
    description:
      'Remove the band photo and delete it. The public page goes back to its decorative level meter, and link previews to the app icon.',
    parameters: Tool.EmptyParams,
    success: ProfileResult,
  },
  DELETE,
)

const GetRecorderSettings = artistTool(
  'get_recorder_settings',
  {
    description:
      'The recorder settings in the app. countInSeconds is the silent countdown between pressing record and the take starting; 0 means recording starts at once.',
    parameters: Tool.EmptyParams,
    success: RecorderSettings,
  },
  READ,
)

const UpdateRecorderSettings = artistTool(
  'update_recorder_settings',
  {
    description: `Change the recorder settings in the app. countInSeconds is a whole number from 0 (no count-in) to ${MAX_COUNT_IN_SECONDS}.`,
    parameters: Schema.Struct({
      countInSeconds: Schema.Number.annotate({
        description: `Seconds of silent countdown before a take starts recording, 0 to ${MAX_COUNT_IN_SECONDS}.`,
      }),
    }),
    success: RecorderSettings,
  },
  EDIT,
)

const ListFans = artistTool(
  'list_fans',
  {
    description:
      'List the fans who signed up on the public page, newest first, with their contact details. This is personal data: share it only with the artist.',
    parameters: Tool.EmptyParams,
    success: Schema.Struct({ fans: Schema.Array(Fan) }),
  },
  READ,
)

const ExportFans = artistTool(
  'export_fans',
  {
    description:
      'The fan list as a CSV file (columns: Email, Full name, First name, Last name, Username, Phone, Address line 1, Address line 2, City, Region, Postal code, Country, Joined), ready to import into a mailing tool such as Mailchimp or Buttondown, or to open in a spreadsheet. Returns the file text with a suggested file name. This is personal data: hand it only to the artist.',
    parameters: Tool.EmptyParams,
    success: Schema.Struct({
      fileName: Schema.String,
      fanCount: Schema.Number,
      csv: Schema.String,
    }),
  },
  READ,
)

const GetSongLink = artistTool(
  'get_song_link',
  {
    description:
      'Get the link to share one song with a friend or post it publicly. It opens the artist’s public page on that song, and link previews in messages and social apps show the song title and the artist. `shows` says what the public sees there: Playable (Released with a primary take), ComingSoon (Shadow) or NotPublic (Private, or Released without a take: the page says the song isn’t out, and the preview names nothing). Release the song with update_song before sharing a NotPublic link.',
    parameters: Schema.Struct({ songId: songIdField }),
    success: Schema.Struct({
      songId: SongId,
      title: Schema.String,
      url: Schema.String,
      shows: Schema.Literals(['Playable', 'ComingSoon', 'NotPublic']),
    }),
  },
  READ,
)

const GetPublicCatalog = artistTool(
  'get_public_catalog',
  {
    description:
      'Exactly what the public sees: the profile, albums and singles. Released songs appear as Playable (their primary take), Shadow songs as ComingSoon, Private songs not at all. Albums with no public songs are left out.',
    parameters: Tool.EmptyParams,
    success: Catalog,
  },
  READ,
)

export const ArtistTools = Toolkit.make(
  ListSongs,
  GetSong,
  GetLyrics,
  SaveLyrics,
  CreateSong,
  UpdateSong,
  DeleteSong,
  SetPrimaryTake,
  LabelTake,
  DeleteTake,
  AddTakeFromUrl,
  AddTakeFromBase64,
  GetTakeAudioLink,
  ListAlbums,
  CreateAlbum,
  RenameAlbum,
  GetProfile,
  UpdateProfile,
  SetProfilePhotoFromUrl,
  SetProfilePhotoFromBase64,
  RemoveProfilePhoto,
  GetRecorderSettings,
  UpdateRecorderSettings,
  ListFans,
  ExportFans,
  GetSongLink,
  GetPublicCatalog,
)

export type ArtistToolName = keyof typeof ArtistTools.tools

// HANDLER HELPERS

const byTrackNumber = Order.mapInput(Order.Number, ({ song }: SongWithTakes) =>
  Option.getOrElse(song.maybeTrackNumber, () => 0),
)

const summarizeSongs = Effect.gen(function* () {
  const store = yield* Store
  const [library, withLyrics] = yield* Effect.all(
    [Studio.library, store.songIdsWithLyrics],
    { concurrency: 'unbounded' },
  )
  return Array.map(library.songs, ({ song, takes }): SongSummary => {
    const maybeAlbum = Option.flatMap(song.maybeAlbumId, albumId =>
      Array.findFirst(library.albums, album => album.id === albumId),
    )
    const maybePrimary = Option.flatMap(song.maybePrimaryTakeId, takeId =>
      Array.findFirst(takes, take => take.id === takeId),
    )
    return {
      songId: song.id,
      title: song.title,
      status: song.status,
      albumId: Option.getOrNull(song.maybeAlbumId),
      albumTitle: Option.getOrNull(
        Option.map(maybeAlbum, album => album.title),
      ),
      trackNumber: Option.getOrNull(song.maybeTrackNumber),
      primaryTakeId: Option.getOrNull(song.maybePrimaryTakeId),
      primaryTakeNumber: Option.getOrNull(
        Option.map(maybePrimary, take => take.number),
      ),
      takeCount: takes.length,
      hasLyrics: withLyrics.has(song.id),
      updatedAt: song.updatedAt,
    }
  })
})

const requestOrigin = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  return yield* Option.match(HttpServerRequest.toURL(request), {
    onNone: () =>
      Effect.fail(new ToolError({ message: 'Could not tell this app’s URL.' })),
    onSome: url => Effect.succeed(url.origin),
  })
})

// The origin public links name: the artist's own domain when SITE_DOMAIN is
// set, else the address this request came in on.
const linkOrigin = Effect.gen(function* () {
  const env = yield* Env
  return canonicalOrigin(
    yield* requestOrigin,
    siteDomainHostname(env.SITE_DOMAIN),
  )
})

const toProfileResult = (profile: Profile) =>
  Effect.map(linkOrigin, origin => ({
    name: profile.name,
    tagline: profile.tagline,
    bio: profile.bio,
    links: Array.map(profile.links, link => ({
      label: link.label,
      url: link.url,
      platform: linkPlatformName(linkPlatform(link.url)),
    })),
    photoUrl: Option.getOrNull(
      Option.map(profile.maybePhotoUrl, path => `${origin}${path}`),
    ),
    publicPageUrl: `${origin}/`,
  }))

const DOWNLOAD_TIMEOUT = Duration.minutes(2)

type Download =
  | { readonly _tag: 'Downloaded'; readonly bytes: Uint8Array }
  | { readonly _tag: 'TooLarge' }

const readCapped = async (
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Download> => {
  if (body === null) {
    return { _tag: 'Downloaded', bytes: new Uint8Array() }
  }
  const reader = body.getReader()
  const chunks: Array<Uint8Array> = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    total += value.byteLength
    if (total > limit) {
      await reader.cancel()
      return { _tag: 'TooLarge' }
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { _tag: 'Downloaded', bytes }
}

const downloadAudio = (url: string) =>
  Effect.gen(function* () {
    const parsed = yield* Effect.try({
      try: () => new URL(url),
      catch: () => new ToolError({ message: 'That is not a valid URL.' }),
    })
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return yield* new ToolError({
        message: 'Only http:// and https:// URLs can be downloaded.',
      })
    }
    const response = yield* Effect.tryPromise({
      try: signal => fetch(parsed, { redirect: 'follow', signal }),
      catch: () =>
        new ToolError({ message: `Could not download ${parsed.href}.` }),
    })
    if (!response.ok) {
      yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve())
      return yield* new ToolError({
        message: `Downloading the audio failed: the server answered HTTP ${response.status}.`,
      })
    }
    const contentType = response.headers.get('content-type')
    const maybeMimeType = Option.orElse(Studio.audioMimeType(contentType), () =>
      Studio.audioMimeTypeFromPath(
        new URL(response.url || parsed.href).pathname,
      ),
    )
    if (Option.isNone(maybeMimeType)) {
      yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve())
      return yield* new ToolError({
        message: `That URL did not return audio (content type ${contentType ?? 'unknown'}). Link directly to an audio file.`,
      })
    }
    const declaredLength = Number(response.headers.get('content-length') ?? '0')
    if (declaredLength > Studio.MAX_UPLOAD_BYTES) {
      yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve())
      return yield* Studio.tooLarge
    }
    const download = yield* Effect.tryPromise({
      try: () => readCapped(response.body, Studio.MAX_UPLOAD_BYTES),
      catch: () =>
        new ToolError({ message: 'The download was interrupted. Try again.' }),
    })
    if (download._tag === 'TooLarge') {
      return yield* Studio.tooLarge
    }
    return { mimeType: maybeMimeType.value, bytes: download.bytes }
  }).pipe(
    Effect.timeoutOrElse({
      duration: DOWNLOAD_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new ToolError({
            message: 'The download took too long and was stopped.',
          }),
        ),
    }),
  )

const BASE64_PATTERN = /^[A-Za-z0-9+/_-]*={0,2}$/

interface Base64Limits {
  readonly field: string
  readonly maxBytes: number
  readonly tooLarge: string
}

const decodeBase64 = (input: string, limits: Base64Limits) =>
  Effect.gen(function* () {
    const data = input.replace(/^data:[^,]*,/, '').replace(/\s+/g, '')
    const tooLarge = new ToolError({ message: limits.tooLarge })
    if (Math.floor((data.length * 3) / 4) > limits.maxBytes + 2) {
      return yield* tooLarge
    }
    const invalid = new ToolError({
      message: `${limits.field} is not valid base64.`,
    })
    if (!BASE64_PATTERN.test(data)) {
      return yield* invalid
    }
    const bytes = yield* Effect.try({
      try: () => fromBase64Url(data),
      catch: () => invalid,
    })
    if (bytes.byteLength > limits.maxBytes) {
      return yield* tooLarge
    }
    return bytes
  })

const decodeBase64Audio = (input: string) =>
  decodeBase64(input, {
    field: 'audioBase64',
    maxBytes: MAX_BASE64_BYTES,
    tooLarge: `Inline audio is limited to ${MAX_BASE64_BYTES / 1024 / 1024} MB. Use add_take_from_url for larger files.`,
  })

const decodeBase64Image = (input: string) =>
  decodeBase64(input, {
    field: 'imageBase64',
    maxBytes: MAX_PHOTO_BYTES,
    tooLarge: Studio.photoTooLarge.message,
  })

const PHOTO_DOWNLOAD_TIMEOUT = Duration.seconds(30)

const downloadImage = (url: string) =>
  Effect.gen(function* () {
    const parsed = yield* Effect.try({
      try: () => new URL(url),
      catch: () => new ToolError({ message: 'That is not a valid URL.' }),
    })
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return yield* new ToolError({
        message: 'Only http:// and https:// URLs can be downloaded.',
      })
    }
    const response = yield* Effect.tryPromise({
      try: signal => fetch(parsed, { redirect: 'follow', signal }),
      catch: () =>
        new ToolError({ message: `Could not download ${parsed.href}.` }),
    })
    if (!response.ok) {
      yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve())
      return yield* new ToolError({
        message: `Downloading the image failed: the server answered HTTP ${response.status}.`,
      })
    }
    const declaredLength = Number(response.headers.get('content-length') ?? '0')
    if (declaredLength > MAX_PHOTO_BYTES) {
      yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve())
      return yield* Studio.photoTooLarge
    }
    const download = yield* Effect.tryPromise({
      try: () => readCapped(response.body, MAX_PHOTO_BYTES),
      catch: () =>
        new ToolError({ message: 'The download was interrupted. Try again.' }),
    })
    if (download._tag === 'TooLarge') {
      return yield* Studio.photoTooLarge
    }
    return download.bytes
  }).pipe(
    Effect.timeoutOrElse({
      duration: PHOTO_DOWNLOAD_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new ToolError({
            message: 'The download took too long and was stopped.',
          }),
        ),
    }),
  )

interface NewTakeParams {
  readonly songId?: SongId
  readonly title?: string
  readonly label?: string
  readonly durationMs?: number
  readonly source?: TakeSource
}

const addTake = (params: NewTakeParams, mimeType: string, audio: Uint8Array) =>
  Studio.addTake({
    maybeSongId: Option.fromUndefinedOr(params.songId),
    maybeTitle: Option.fromUndefinedOr(params.title),
    mimeType,
    audio,
    source: params.source ?? 'Upload',
    maybeDurationMs: Option.fromUndefinedOr(params.durationMs),
    maybeLabel: Option.fromUndefinedOr(params.label),
  })

// HANDLERS

const ArtistToolHandlers = ArtistTools.toLayer({
  list_songs: params =>
    asTool(
      summarizeSongs.pipe(
        Effect.map(
          Array.filter(summary => {
            const query = String.trim(params.query ?? '').toLowerCase()
            return (
              (query === '' || summary.title.toLowerCase().includes(query)) &&
              (params.albumId === undefined ||
                summary.albumId === params.albumId) &&
              (params.status === undefined ||
                summary.status === params.status) &&
              (params.singlesOnly !== true || summary.albumId === null)
            )
          }),
        ),
        Effect.map(songs => ({ songs })),
      ),
    ),

  get_song: ({ songId }) =>
    asTool(
      Effect.map(Studio.songDetail(songId), detail => {
        return {
          song: detail.song,
          album: Option.getOrNull(
            Option.flatMap(detail.song.maybeAlbumId, albumId =>
              Array.findFirst(detail.albums, album => album.id === albumId),
            ),
          ),
          takes: detail.takes,
          currentLyrics: Option.getOrNull(Array.head(detail.lyricVersions)),
          lyricHistory: Array.map(detail.lyricVersions, version => ({
            id: version.id,
            createdAt: version.createdAt,
            characters: version.body.length,
            firstLine: (version.body.split('\n').find(String.isNonEmpty) ?? '')
              .trim()
              .slice(0, 80),
          })),
        }
      }),
    ),

  get_lyrics: ({ songId, versionId, includeHistory }) =>
    asTool(
      Effect.gen(function* () {
        const detail = yield* Studio.songDetail(songId)
        const lyrics =
          versionId === undefined
            ? Option.getOrNull(Array.head(detail.lyricVersions))
            : yield* Option.match(
                Array.findFirst(
                  detail.lyricVersions,
                  version => version.id === versionId,
                ),
                {
                  onNone: () =>
                    Effect.fail(
                      new ToolError({
                        message:
                          'Lyric version not found for this song. Use get_lyrics with includeHistory to see versions.',
                      }),
                    ),
                  onSome: Effect.succeed,
                },
              )
        return {
          songId: detail.song.id,
          songTitle: detail.song.title,
          lyrics,
          ...(includeHistory === true ? { history: detail.lyricVersions } : {}),
        }
      }),
    ),

  save_lyrics: ({ songId, body }) => asTool(Studio.saveLyrics(songId, body)),

  create_song: ({ title }) => asTool(Studio.createSong(title)),

  update_song: ({ songId, title, status, albumId, primaryTakeId }) =>
    asTool(
      Studio.updateSong(songId, {
        ...(title === undefined ? {} : { title }),
        ...(status === undefined ? {} : { status }),
        ...(albumId === undefined
          ? {}
          : { maybeAlbumId: Option.fromNullOr(albumId) }),
        ...(primaryTakeId === undefined ? {} : { primaryTakeId }),
      }),
    ),

  delete_song: ({ songId }) =>
    asTool(Effect.as(Studio.deleteSong(songId), { deletedSongId: songId })),

  set_primary_take: ({ takeId }) =>
    asTool(
      Effect.gen(function* () {
        const { song } = yield* Studio.findTake(takeId)
        return yield* Studio.updateSong(song.id, { primaryTakeId: takeId })
      }),
    ),

  label_take: ({ takeId, label }) =>
    asTool(Studio.labelTake(takeId, Option.fromNullOr(label))),

  delete_take: ({ takeId }) =>
    asTool(
      Effect.gen(function* () {
        const { song } = yield* Studio.findTake(takeId)
        yield* Studio.deleteTake(takeId)
        const store = yield* Store
        const updated = yield* Studio.orNotFound('song')(
          store.findSong(song.id),
        )
        return { deletedTakeId: takeId, song: updated }
      }),
    ),

  add_take_from_url: params =>
    asTool(
      Effect.gen(function* () {
        const { mimeType, bytes } = yield* downloadAudio(params.url)
        return yield* addTake(params, mimeType, bytes)
      }),
    ),

  add_take_from_base64: params =>
    asTool(
      Effect.gen(function* () {
        const bytes = yield* decodeBase64Audio(params.audioBase64)
        return yield* addTake(params, params.mimeType, bytes)
      }),
    ),

  get_take_audio_link: ({ takeId }) =>
    asTool(
      Effect.gen(function* () {
        const { song, take } = yield* Studio.findTake(takeId)
        const link = yield* signedAudioLink(yield* requestOrigin, take.id)
        return {
          takeId: take.id,
          songId: take.songId,
          url: link.url,
          downloadUrl: `${link.url}&download`,
          fileName: takeFileName(
            {
              songTitle: song.title,
              takeNumber: take.number,
              maybeLabel: take.maybeLabel,
            },
            fileExtension(take.mimeType),
          ),
          expiresAt: link.expiresAt,
          mimeType: take.mimeType,
          sizeBytes: take.sizeBytes,
        }
      }),
    ),

  list_albums: () =>
    asTool(
      Effect.map(Studio.library, library => ({
        albums: Array.map(library.albums, album => ({
          album,
          songs: Array.map(
            Array.sort(
              Array.filter(library.songs, ({ song }) =>
                Option.contains(song.maybeAlbumId, album.id),
              ),
              byTrackNumber,
            ),
            ({ song }) => ({
              songId: song.id,
              title: song.title,
              status: song.status,
              trackNumber: Option.getOrNull(song.maybeTrackNumber),
            }),
          ),
        })),
      })),
    ),

  create_album: ({ title }) => asTool(Studio.createAlbum(title)),

  rename_album: ({ albumId, title }) =>
    asTool(Studio.renameAlbum(albumId, title)),

  get_profile: () => asTool(Effect.flatMap(Studio.profile, toProfileResult)),

  update_profile: ({ name, tagline, bio, links }) =>
    asTool(
      Effect.gen(function* () {
        const current = yield* Studio.profile
        const saved = yield* Studio.updateProfile({
          name: name ?? current.name,
          tagline: tagline ?? current.tagline,
          ...(bio === undefined ? {} : { bio }),
          ...(links === undefined
            ? {}
            : {
                links: Array.map(links, link => ({
                  label: link.label ?? '',
                  url: link.url,
                })),
              }),
        })
        return yield* toProfileResult(saved)
      }),
    ),

  set_profile_photo_from_url: ({ url }) =>
    asTool(
      downloadImage(url).pipe(
        Effect.flatMap(Studio.setPhoto),
        Effect.flatMap(toProfileResult),
      ),
    ),

  set_profile_photo_from_base64: ({ imageBase64 }) =>
    asTool(
      decodeBase64Image(imageBase64).pipe(
        Effect.flatMap(Studio.setPhoto),
        Effect.flatMap(toProfileResult),
      ),
    ),

  remove_profile_photo: () =>
    asTool(Effect.flatMap(Studio.removePhoto, toProfileResult)),

  get_recorder_settings: () => asTool(Studio.recorderSettings),

  update_recorder_settings: ({ countInSeconds }) =>
    asTool(Studio.updateRecorderSettings({ countInSeconds })),

  list_fans: () => asTool(Effect.map(Studio.listFans, fans => ({ fans }))),

  export_fans: () => asTool(Studio.fansCsv),

  get_song_link: ({ songId }) =>
    asTool(
      Effect.flatMap(linkOrigin, origin => Studio.songLink(songId, origin)),
    ),

  get_public_catalog: () => asTool(Studio.catalog),
})

// SERVER

const INSTRUCTIONS = `Audetic Takes is one artist's (or band's) private song workshop and public music page. These tools act as that artist, with full control. Act on the artist's requests; ask before deleting anything or before releasing music publicly unless they asked for it.

Vocabulary:
- Song: a piece of music being written. It has a title, a release status, optionally an album, takes and lyrics.
- Take: one recording (audio file) of a song. Takes are numbered per song (TK 01, TK 02, ...) and may have a short label. Exactly one take is the song's primary take: the one that plays in playlists and on the public page. A song's first take becomes primary automatically; change it with set_primary_take.
- Lyrics are versioned. save_lyrics always adds a new version holding the complete text; earlier versions are kept and never edited. "The lyrics" means the newest version.
- Album: an ordered collection of songs. Songs not on an album are singles.
- Release status: Private (only the artist sees it), Shadow (shown publicly greyed out as "coming soon", not playable), Released (the public can play its primary take). get_public_catalog shows exactly what the public sees.
- Profile: what the public page says about the artist: the artist or band name, a one-line tagline, a short bio, links to the artist elsewhere (socials, streaming, shop, booking email; each gets its platform's icon) and one band photo, which is also the preview image when the page or a song is shared.
- Fans: people who signed up on the public page; their contact details are private.
- Recorder settings: the count-in, a silent countdown in seconds before the app's recorder starts a take (default 3, 0 turns it off).

Tips: find ids with list_songs (filter by title with "query") and list_albums. get_song shows a song's takes and lyrics. To hear or hand off a take's audio, get_take_audio_link returns a temporary URL. To share a song with fans, get_song_link returns its public link. To move the fan list into a mailing tool, export_fans returns it as CSV. Add audio with add_take_from_url (files up to 95 MB) or add_take_from_base64 (short clips up to 10 MB). Timestamps are Unix epoch milliseconds. Errors come back as tool errors with a message saying what to fix.`

const unauthorized = (message: string) =>
  HttpServerResponse.jsonUnsafe(
    { error: message },
    {
      status: 401,
      headers: {
        'www-authenticate':
          'Bearer realm="Audetic Takes", error="invalid_token", error_description="Create an agent key in Setup, Agents and send it as Authorization: Bearer aud_..."',
      },
    },
  )

// Requires a valid agent key on every MCP request. Browser sessions are not
// accepted here: agents authenticate with keys.
const makeAgentKeyGate = <E>(services: Layer.Layer<Store | Env, E>) =>
  HttpRouter.middleware(httpEffect =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const maybeToken = bearerToken(request.headers['authorization'])
      if (Option.isNone(maybeToken)) {
        return unauthorized('An agent key is required.')
      }
      const maybeKey = yield* authenticateAgentKey(maybeToken.value).pipe(
        Effect.provide(services),
        Effect.orDie,
      )
      if (Option.isNone(maybeKey)) {
        return unauthorized(
          'That agent key is not valid. It may have been revoked.',
        )
      }
      return yield* httpEffect
    }),
  )

export const McpRoutes = <E>(services: Layer.Layer<Store | Env, E>) =>
  McpServer.layerHttpRequestScoped({
    name: 'Audetic Takes',
    version: '1.0.0',
    description:
      'Manage an artist’s songs, takes (audio), versioned lyrics, albums, releases, public profile (bio, links, photo) and fans.',
    instructions: INSTRUCTIONS,
    path: mcpPath,
    protocols: [McpProtocol.v2026_07_28],
    registrations: McpServer.toolkit(ArtistTools).pipe(
      Layer.provide(ArtistToolHandlers),
    ),
  }).pipe(Layer.provide(makeAgentKeyGate(services).layer))

// COVERAGE
// NOTE: Every artist endpoint maps to the MCP tools that cover it. Adding an
// endpoint to StudioGroup without a tool fails the type check here and the
// test in mcp.test.ts.

export const studioToolCoverage: Record<
  keyof typeof StudioGroup.endpoints,
  ReadonlyArray<ArtistToolName>
> = {
  library: ['list_songs', 'list_albums'],
  createSong: ['create_song'],
  song: ['get_song', 'get_lyrics'],
  updateSong: ['update_song', 'set_primary_take'],
  deleteSong: ['delete_song'],
  saveLyrics: ['save_lyrics'],
  updateTake: ['label_take'],
  deleteTake: ['delete_take'],
  createAlbum: ['create_album'],
  renameAlbum: ['rename_album'],
  updateProfile: ['update_profile', 'get_profile'],
  removeProfilePhoto: ['remove_profile_photo'],
  recorderSettings: ['get_recorder_settings'],
  updateRecorderSettings: ['update_recorder_settings'],
  fans: ['list_fans'],
}

// The audio routes in ./audio.ts, the photo upload in ./photo.ts, the fan
// export in ./fanExport.ts, the public catalog and the song links served by
// ./songPage.ts.
export const otherToolCoverage = {
  uploadTake: ['add_take_from_url', 'add_take_from_base64'],
  takeAudio: ['get_take_audio_link'],
  uploadProfilePhoto: [
    'set_profile_photo_from_url',
    'set_profile_photo_from_base64',
  ],
  fansCsv: ['export_fans'],
  catalog: ['get_public_catalog'],
  songPage: ['get_song_link'],
} satisfies Record<string, ReadonlyArray<ArtistToolName>>

import { Schema } from 'effect'
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from 'effect/http-api'

import {
  AgentKey,
  AgentKeyId,
  Album,
  AlbumId,
  Catalog,
  CreatedAgentKey,
  Fan,
  Library,
  LyricVersion,
  MailingAddress,
  Profile,
  ProfileLink,
  RecorderSettings,
  ReleaseStatus,
  Song,
  SongDetail,
  SongId,
  Take,
  TakeId,
  Viewer,
} from './domain'

// ERRORS

export class NotSignedIn extends Schema.TaggedError<NotSignedIn>()(
  'NotSignedIn',
  {},
  { httpApiStatus: 401 },
) {}

export class NotAllowed extends Schema.TaggedError<NotAllowed>()(
  'NotAllowed',
  {},
  { httpApiStatus: 403 },
) {}

export class NotFound extends Schema.TaggedError<NotFound>()(
  'NotFound',
  { resource: Schema.String },
  { httpApiStatus: 404 },
) {}

export class Invalid extends Schema.TaggedError<Invalid>()(
  'Invalid',
  { message: Schema.String },
  { httpApiStatus: 422 },
) {}

export class Conflict extends Schema.TaggedError<Conflict>()(
  'Conflict',
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

const ArtistOnly = [NotSignedIn, NotAllowed] as const

// PAYLOADS

export const Credentials = Schema.Struct({
  username: Schema.String,
  password: Schema.String,
})
export type Credentials = typeof Credentials.Type

export const FanSignup = Schema.Struct({
  username: Schema.String,
  fullName: Schema.String,
  email: Schema.String,
  password: Schema.String,
  maybePhone: Schema.OptionFromNullOr(Schema.String),
  maybeMailingAddress: Schema.OptionFromNullOr(MailingAddress),
})
export type FanSignup = typeof FanSignup.Type

export const SongChanges = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(ReleaseStatus),
  maybeAlbumId: Schema.optionalKey(Schema.OptionFromNullOr(AlbumId)),
  primaryTakeId: Schema.optionalKey(TakeId),
})
export type SongChanges = typeof SongChanges.Type

export const TakeChanges = Schema.Struct({
  maybeLabel: Schema.OptionFromNullOr(Schema.String),
})
export type TakeChanges = typeof TakeChanges.Type

export const AlbumChanges = Schema.Struct({ title: Schema.String })
export type AlbumChanges = typeof AlbumChanges.Type

export const LyricsDraft = Schema.Struct({ body: Schema.String })
export type LyricsDraft = typeof LyricsDraft.Type

// NOTE: The photo is set through its own route (`profilePhotoPath`), so a
// profile save never touches it. `bio` and `links` may be left out, which
// keeps what is saved; `links` replaces the whole list.
export const ProfileDraft = Schema.Struct({
  name: Schema.String,
  tagline: Schema.String,
  bio: Schema.optionalKey(Schema.String),
  links: Schema.optionalKey(Schema.Array(ProfileLink)),
})
export type ProfileDraft = typeof ProfileDraft.Type

export const AgentKeyDraft = Schema.Struct({ name: Schema.String })
export type AgentKeyDraft = typeof AgentKeyDraft.Type

// GROUPS

export class SessionGroup extends HttpApiGroup.make('session')
  .add(HttpApiEndpoint.get('current', '/session', { success: Viewer }))
  .add(
    HttpApiEndpoint.post('signIn', '/session', {
      payload: Credentials,
      success: Viewer,
      error: [NotSignedIn],
    }),
  )
  .add(HttpApiEndpoint.delete('signOut', '/session'))
  .add(
    HttpApiEndpoint.post('joinAsFan', '/fans', {
      payload: FanSignup,
      success: Viewer,
      error: [Invalid, Conflict],
    }),
  ) {}

export class PublicGroup extends HttpApiGroup.make('public').add(
  HttpApiEndpoint.get('catalog', '/catalog', { success: Catalog }),
) {}

export class StudioGroup extends HttpApiGroup.make('studio')
  .add(
    HttpApiEndpoint.get('library', '/library', {
      success: Library,
      error: ArtistOnly,
    }),
  )
  .add(
    HttpApiEndpoint.post('createSong', '/songs', {
      payload: Schema.Struct({ title: Schema.String }),
      success: Song,
      error: [...ArtistOnly, Invalid],
    }),
  )
  .add(
    HttpApiEndpoint.get('song', '/songs/:songId', {
      params: { songId: SongId },
      success: SongDetail,
      error: [...ArtistOnly, NotFound],
    }),
  )
  .add(
    HttpApiEndpoint.patch('updateSong', '/songs/:songId', {
      params: { songId: SongId },
      payload: SongChanges,
      success: Song,
      error: [...ArtistOnly, NotFound, Invalid],
    }),
  )
  .add(
    HttpApiEndpoint.delete('deleteSong', '/songs/:songId', {
      params: { songId: SongId },
      error: [...ArtistOnly, NotFound],
    }),
  )
  .add(
    HttpApiEndpoint.post('saveLyrics', '/songs/:songId/lyrics', {
      params: { songId: SongId },
      payload: LyricsDraft,
      success: LyricVersion,
      error: [...ArtistOnly, NotFound],
    }),
  )
  .add(
    HttpApiEndpoint.patch('updateTake', '/takes/:takeId', {
      params: { takeId: TakeId },
      payload: TakeChanges,
      success: Take,
      error: [...ArtistOnly, NotFound],
    }),
  )
  .add(
    HttpApiEndpoint.delete('deleteTake', '/takes/:takeId', {
      params: { takeId: TakeId },
      error: [...ArtistOnly, NotFound],
    }),
  )
  .add(
    HttpApiEndpoint.post('createAlbum', '/albums', {
      payload: AlbumChanges,
      success: Album,
      error: [...ArtistOnly, Invalid],
    }),
  )
  .add(
    HttpApiEndpoint.patch('renameAlbum', '/albums/:albumId', {
      params: { albumId: AlbumId },
      payload: AlbumChanges,
      success: Album,
      error: [...ArtistOnly, NotFound, Invalid],
    }),
  )
  .add(
    HttpApiEndpoint.put('updateProfile', '/profile', {
      payload: ProfileDraft,
      success: Profile,
      error: [...ArtistOnly, Invalid],
    }),
  )
  .add(
    HttpApiEndpoint.delete('removeProfilePhoto', '/profile/photo', {
      success: Profile,
      error: ArtistOnly,
    }),
  )
  .add(
    HttpApiEndpoint.get('recorderSettings', '/recorder-settings', {
      success: RecorderSettings,
      error: ArtistOnly,
    }),
  )
  .add(
    HttpApiEndpoint.put('updateRecorderSettings', '/recorder-settings', {
      payload: RecorderSettings,
      success: RecorderSettings,
      error: [...ArtistOnly, Invalid],
    }),
  )
  .add(
    HttpApiEndpoint.get('fans', '/fans', {
      success: Schema.Array(Fan),
      error: ArtistOnly,
    }),
  ) {}

// NOTE: Agent keys are managed only from a signed-in browser session. A request
// authenticated with an agent key gets NotAllowed here, so an agent can never
// mint or revoke keys.
export class AgentKeysGroup extends HttpApiGroup.make('agentKeys')
  .add(
    HttpApiEndpoint.get('list', '/agent-keys', {
      success: Schema.Array(AgentKey),
      error: ArtistOnly,
    }),
  )
  .add(
    HttpApiEndpoint.post('create', '/agent-keys', {
      payload: AgentKeyDraft,
      success: CreatedAgentKey,
      error: [...ArtistOnly, Invalid],
    }),
  )
  .add(
    HttpApiEndpoint.delete('revoke', '/agent-keys/:agentKeyId', {
      params: { agentKeyId: AgentKeyId },
      error: [...ArtistOnly, NotFound],
    }),
  ) {}

export class AudeticApi extends HttpApi.make('AudeticTakes')
  .add(SessionGroup)
  .add(PublicGroup)
  .add(StudioGroup)
  .add(AgentKeysGroup)
  .prefix('/api') {}

// AUDIO ROUTES
// NOTE: Audio bytes bypass the JSON API: uploads stream straight into R2 and
// playback supports HTTP range requests, which the typed API does not model.

export const UploadedTake = Schema.Struct({ song: Song, take: Take })
export type UploadedTake = typeof UploadedTake.Type

export const takeUploadPath = '/api/takes'
export const takeAudioPath = (takeId: TakeId): string =>
  `/api/takes/${encodeURIComponent(takeId)}/audio`

// PROFILE PHOTO
// NOTE: Like audio, the photo's bytes bypass the JSON API. The artist PUTs
// the image as the request body; anyone can GET it at the profile's
// `maybePhotoUrl`.

export const profilePhotoPath = '/api/profile/photo'
export const photoPathPrefix = '/api/photos/'

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024
export const PHOTO_MIME_TYPES: ReadonlyArray<string> = [
  'image/jpeg',
  'image/png',
  'image/webp',
]

// FAN EXPORT
// NOTE: The fan list as a CSV file download, for a mailing tool.

export const fansCsvPath = '/api/fans.csv'

// AGENT ACCESS
// NOTE: Served by the Worker for AI agents. The Setup page shows these as full
// URLs on the app's own origin.

export const mcpPath = '/mcp'
export const openApiPath = '/api/openapi.json'
export const llmsTxtPath = '/llms.txt'

// SONG LINKS
// NOTE: The link to one song on the public page. The Worker serves it with
// link preview tags, and the app opens the public page on that song.

export const songPagePrefix = '/listen/'

export const songPagePath = (songId: SongId): string =>
  `${songPagePrefix}${encodeURIComponent(songId)}`

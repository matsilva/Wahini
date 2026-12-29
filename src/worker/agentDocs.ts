// Documents for AI agents, built for the origin they were requested from:
// the OpenAPI description of the JSON API and /llms.txt.

import { Effect, Layer, Option } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { OpenApi } from 'effect/http-api'

import {
  AudeticApi,
  MAX_PHOTO_BYTES,
  fansCsvPath,
  llmsTxtPath,
  mcpPath,
  openApiPath,
  photoPathPrefix,
  profilePhotoPath,
  songPagePrefix,
  takeUploadPath,
} from '../shared/api'
import { SESSION_COOKIE } from './auth'
import { MAX_UPLOAD_BYTES } from './studio'

const MAX_UPLOAD_MB = MAX_UPLOAD_BYTES / 1024 / 1024
const MAX_PHOTO_MB = MAX_PHOTO_BYTES / 1024 / 1024

const AGENT_KEY_SCHEME = 'agentKey'
const SESSION_SCHEME = 'session'

const ARTIST_SECURITY = [{ [AGENT_KEY_SCHEME]: [] }, { [SESSION_SCHEME]: [] }]
const SESSION_ONLY_SECURITY = [{ [SESSION_SCHEME]: [] }]

const API_DESCRIPTION = `The JSON API of an Audetic Takes deployment: one artist's songs, takes (audio recordings), versioned lyrics, albums, release status, public profile (name, tagline, bio, links, photo) and fans.

Authenticate as the artist with an agent key created in the app under Setup → Agents: send \`Authorization: Bearer aud_...\`. Agent keys can call every endpoint except /api/agent-keys, which needs the artist's browser session. The same capabilities are available as MCP tools at ${mcpPath}.

Optional values are encoded as null (fields named \`maybe...\`). Timestamps are Unix epoch milliseconds. Errors carry a \`_tag\` (NotSignedIn 401, NotAllowed 403, NotFound 404, Conflict 409, Invalid 422) and a \`message\` where useful.`

const takeIdParameter = {
  name: 'takeId',
  in: 'path',
  required: true,
  schema: { type: 'string' },
}

// The audio routes are plain HTTP routes outside the typed API.
const audioPaths = {
  [takeUploadPath]: {
    post: {
      tags: ['audio'],
      operationId: 'audio.uploadTake',
      summary: 'Upload a take',
      description: `Send the raw audio file as the request body with its audio/* Content-Type (at most ${MAX_UPLOAD_MB} MB). The take goes to \`songId\`, or to a new song titled \`title\` when \`songId\` is omitted. A song's first take becomes its primary take.`,
      security: ARTIST_SECURITY,
      parameters: [
        {
          name: 'songId',
          in: 'query',
          schema: { type: 'string' },
          description: 'Existing song to add the take to.',
        },
        {
          name: 'title',
          in: 'query',
          schema: { type: 'string' },
          description: 'Title of the new song when songId is omitted.',
        },
        {
          name: 'label',
          in: 'query',
          schema: { type: 'string' },
          description: 'Optional take label.',
        },
        {
          name: 'durationMs',
          in: 'query',
          schema: { type: 'number' },
          description: 'Length in milliseconds, if known.',
        },
        {
          name: 'source',
          in: 'query',
          schema: { type: 'string', enum: ['Recording', 'Upload'] },
          description: 'Defaults to Upload.',
        },
      ],
      requestBody: {
        required: true,
        content: {
          'audio/*': { schema: { type: 'string', format: 'binary' } },
        },
      },
      responses: {
        '201': {
          description: 'The take and its (possibly new) song.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  song: { type: 'object' },
                  take: { type: 'object' },
                },
              },
            },
          },
        },
        '400': { description: 'Empty file or bad query.' },
        '401': { description: 'Not signed in.' },
        '404': { description: 'songId does not exist.' },
        '413': { description: `Larger than ${MAX_UPLOAD_MB} MB.` },
        '415': { description: 'Not an audio Content-Type.' },
      },
    },
  },
  '/api/takes/{takeId}/audio': {
    get: {
      tags: ['audio'],
      operationId: 'audio.takeAudio',
      summary: "Stream a take's audio",
      description:
        'Returns the audio bytes with HTTP range support (206 for Range requests). The artist can fetch any take; the public only the primary take of a Released song. A signed link from the MCP tool get_take_audio_link (`expires` and `signature` query parameters) works without credentials until it expires. Add `download` to the query to get the file as an attachment named "Song Title - TK 03 (label).ext". The bytes are always the take\'s original format.',
      security: [...ARTIST_SECURITY, {}],
      parameters: [
        takeIdParameter,
        { name: 'expires', in: 'query', schema: { type: 'string' } },
        { name: 'signature', in: 'query', schema: { type: 'string' } },
        {
          name: 'download',
          in: 'query',
          description: 'Present to send the audio as a named file download.',
          schema: { type: 'string' },
        },
        { name: 'Range', in: 'header', schema: { type: 'string' } },
      ],
      responses: {
        '200': { description: 'The whole file.' },
        '206': { description: 'The requested byte range.' },
        '403': { description: 'The signed link is invalid or expired.' },
        '404': { description: 'No such take, or not visible to you.' },
      },
    },
  },
}

// The photo and the fan export are plain HTTP routes too.
const profilePaths = {
  [profilePhotoPath]: {
    put: {
      tags: ['profile'],
      operationId: 'profile.uploadPhoto',
      summary: 'Set the band photo',
      description: `Send a JPEG, PNG or WebP image as the request body (at most ${MAX_PHOTO_MB} MB; about 1600 pixels on the long side is plenty). It replaces, and deletes, the current photo. Remove the photo with DELETE on the same path.`,
      security: ARTIST_SECURITY,
      requestBody: {
        required: true,
        content: {
          'image/*': { schema: { type: 'string', format: 'binary' } },
        },
      },
      responses: {
        '200': { description: 'The updated profile.' },
        '400': { description: 'Empty file.' },
        '401': { description: 'Not signed in.' },
        '413': { description: `Larger than ${MAX_PHOTO_MB} MB.` },
        '415': { description: 'Not a JPEG, PNG or WebP image.' },
      },
    },
  },
  [`${photoPathPrefix}{photoId}`]: {
    get: {
      tags: ['profile'],
      operationId: 'profile.photo',
      summary: 'The band photo',
      description:
        "Public. The profile's `maybePhotoUrl` is this path; a new photo gets a new one, so responses are cacheable forever.",
      security: [{}],
      parameters: [
        {
          name: 'photoId',
          in: 'path',
          required: true,
          schema: { type: 'string' },
        },
      ],
      responses: {
        '200': { description: 'The image.' },
        '404': { description: 'No such photo.' },
      },
    },
  },
  [fansCsvPath]: {
    get: {
      tags: ['studio'],
      operationId: 'studio.fansCsv',
      summary: 'Export fans as CSV',
      description:
        'The fan list as a CSV file attachment (Email, Full name, First name, Last name, Username, Phone, address columns, Joined), for a mailing tool or a spreadsheet.',
      security: ARTIST_SECURITY,
      responses: {
        '200': { description: 'text/csv' },
        '401': { description: 'Not signed in.' },
      },
    },
  },
}

const isOperation = (
  value: unknown,
): value is { readonly tags: ReadonlyArray<string> } =>
  typeof value === 'object' &&
  value !== null &&
  'tags' in value &&
  globalThis.Array.isArray(value.tags)

const securityFor = (tags: ReadonlyArray<string>) =>
  tags.includes('agentKeys')
    ? SESSION_ONLY_SECURITY
    : tags.includes('studio')
      ? ARTIST_SECURITY
      : []

export const openApiDocument = (origin: string) => {
  const spec = OpenApi.fromApi(AudeticApi)
  const paths = Object.fromEntries(
    Object.entries(spec.paths).map(([path, pathItem]) => [
      path,
      Object.fromEntries(
        Object.entries(pathItem).map(([key, value]) => [
          key,
          isOperation(value)
            ? { ...value, security: securityFor(value.tags) }
            : value,
        ]),
      ),
    ]),
  )
  return {
    ...spec,
    info: {
      ...spec.info,
      title: 'Audetic Takes API',
      description: API_DESCRIPTION,
    },
    servers: [{ url: origin }],
    paths: { ...paths, ...audioPaths, ...profilePaths },
    components: {
      ...spec.components,
      securitySchemes: {
        ...spec.components.securitySchemes,
        [AGENT_KEY_SCHEME]: {
          type: 'http',
          scheme: 'bearer',
          description:
            'An agent key (aud_...) created in Setup → Agents. Acts as the artist.',
        },
        [SESSION_SCHEME]: {
          type: 'apiKey',
          in: 'cookie',
          name: SESSION_COOKIE,
          description: 'The browser session set by POST /api/session.',
        },
      },
    },
  }
}

export const llmsTxt = (origin: string) => `# Audetic Takes

> One artist's (or band's) song workshop and public music page. An agent with an agent key acts as the artist: it can manage songs, takes (audio recordings), versioned lyrics, albums, release status, the public profile (bio, links, photo), and read and export the fan list.

## Connect

- MCP (Streamable HTTP, protocol 2026-07-28): ${origin}${mcpPath}
- JSON API (OpenAPI 3.1): ${origin}${openApiPath}
- Authentication: create an agent key in the app under Setup → Agents, then send \`Authorization: Bearer aud_...\` on every request. Keys cannot manage keys.

## Vocabulary

- Song: has a title, a release status, optionally an album, takes and lyrics.
- Take: one audio recording of a song, numbered TK 01, TK 02, ... One take is the song's primary take (plays in playlists and publicly).
- Lyrics: versioned. Saving adds a new version with the complete text; history is kept.
- Album: an ordered set of songs. Songs on no album are singles.
- Release status: Private (artist only), Shadow (listed publicly as "coming soon", not playable), Released (public can play the primary take).
- Profile: what the public page says about the artist: name, one-line tagline, a short bio, links elsewhere (socials, streaming, shop, booking email; each shows its platform's icon, read from the URL) and one band photo, which is also the preview image for shared links.
- Fans: people who signed up publicly. Their contact details are private.
- Recorder settings: the count-in, a silent countdown in seconds (0 to 10, default 3) before the app's recorder starts a take.

## Audio

- Upload: \`POST ${origin}${takeUploadPath}?songId=<id>\` (or \`?title=<new song title>\`; optional \`label\`, \`durationMs\`, \`source=Recording|Upload\`) with the raw file as the body and an \`audio/*\` Content-Type, at most ${MAX_UPLOAD_MB} MB. Returns 201 \`{ song, take }\`.
- Download: \`GET ${origin}/api/takes/<takeId>/audio\` with the bearer key; supports Range requests. Add \`?download\` to receive it as a file named \`Song Title - TK 03 (label).ext\` in the take's original format. The MCP tool get_take_audio_link returns a signed \`url\` and \`downloadUrl\` that work without a key for one hour.
- MCP tools add_take_from_url and add_take_from_base64 (up to 10 MB) add takes without a raw upload.

## Profile

- MCP tools get_profile and update_profile read and change the name, tagline, bio and links (\`links\` replaces the whole list, in display order).
- Photo: \`PUT ${origin}${profilePhotoPath}\` with a JPEG, PNG or WebP image as the body (at most ${MAX_PHOTO_MB} MB), or the MCP tools set_profile_photo_from_url, set_profile_photo_from_base64 and remove_profile_photo.

## Fans

- Export: \`GET ${origin}${fansCsvPath}\` returns the fan list as a CSV file for a mailing tool; the MCP tool export_fans returns the same text. list_fans returns them as JSON.

## Sharing

- Public page: ${origin}/ shows the profile and lists every Released and Shadow song, with link preview tags (name, tagline, photo).
- Song link: \`${origin}${songPagePrefix}<songId>\` opens the public page on one song, ready to play, with link preview tags (title, artist) for messages and social apps. Released songs with a primary take can be played there; Shadow songs show as coming soon; Private songs are not shown and their link names nothing. The MCP tool get_song_link returns a song's link and what it shows.
`

const requestOrigin = Effect.map(HttpServerRequest.HttpServerRequest, request =>
  Option.getOrElse(
    Option.map(HttpServerRequest.toURL(request), url => url.origin),
    () => '',
  ),
)

export const AgentDocRoutes = Layer.mergeAll(
  HttpRouter.add(
    'GET',
    openApiPath,
    Effect.map(requestOrigin, origin =>
      HttpServerResponse.jsonUnsafe(openApiDocument(origin), {
        headers: { 'cache-control': 'public, max-age=300' },
      }),
    ),
  ),
  HttpRouter.add(
    'GET',
    llmsTxtPath,
    Effect.map(requestOrigin, origin =>
      HttpServerResponse.text(llmsTxt(origin), {
        contentType: 'text/plain; charset=utf-8',
        headers: { 'cache-control': 'public, max-age=300' },
      }),
    ),
  ),
)

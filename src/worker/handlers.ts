import { Effect, Layer } from 'effect'
import { HttpApiBuilder } from 'effect/http-api'

import { AudeticApi } from '../shared/api'
import { createAgentKey, listAgentKeys, revokeAgentKey } from './agentKeys'
import {
  currentViewer,
  joinAsFan,
  requireArtist,
  requireArtistSession,
  signIn,
  signOut,
} from './auth'
import * as Studio from './studio'

const SessionHandlers = HttpApiBuilder.group(AudeticApi, 'session', handlers =>
  handlers
    .handle('current', () => currentViewer)
    .handle('signIn', ({ payload }) =>
      signIn(payload.username, payload.password),
    )
    .handle('signOut', () => signOut)
    .handle('joinAsFan', ({ payload }) => joinAsFan(payload)),
)

const PublicHandlers = HttpApiBuilder.group(AudeticApi, 'public', handlers =>
  handlers.handle('catalog', () => Studio.catalog),
)

const StudioHandlers = HttpApiBuilder.group(AudeticApi, 'studio', handlers =>
  handlers
    .handle('library', () => Effect.andThen(requireArtist, Studio.library))
    .handle('createSong', ({ payload }) =>
      Effect.andThen(requireArtist, Studio.createSong(payload.title)),
    )
    .handle('song', ({ params }) =>
      Effect.andThen(requireArtist, Studio.songDetail(params.songId)),
    )
    .handle('updateSong', ({ params, payload }) =>
      Effect.andThen(requireArtist, Studio.updateSong(params.songId, payload)),
    )
    .handle('deleteSong', ({ params }) =>
      Effect.andThen(requireArtist, Studio.deleteSong(params.songId)),
    )
    .handle('saveLyrics', ({ params, payload }) =>
      Effect.andThen(
        requireArtist,
        Studio.saveLyrics(params.songId, payload.body),
      ),
    )
    .handle('updateTake', ({ params, payload }) =>
      Effect.andThen(
        requireArtist,
        Studio.labelTake(params.takeId, payload.maybeLabel),
      ),
    )
    .handle('deleteTake', ({ params }) =>
      Effect.andThen(requireArtist, Studio.deleteTake(params.takeId)),
    )
    .handle('createAlbum', ({ payload }) =>
      Effect.andThen(requireArtist, Studio.createAlbum(payload.title)),
    )
    .handle('renameAlbum', ({ params, payload }) =>
      Effect.andThen(
        requireArtist,
        Studio.renameAlbum(params.albumId, payload.title),
      ),
    )
    .handle('updateProfile', ({ payload }) =>
      Effect.andThen(requireArtist, Studio.updateProfile(payload)),
    )
    .handle('removeProfilePhoto', () =>
      Effect.andThen(requireArtist, Studio.removePhoto),
    )
    .handle('recorderSettings', () =>
      Effect.andThen(requireArtist, Studio.recorderSettings),
    )
    .handle('updateRecorderSettings', ({ payload }) =>
      Effect.andThen(requireArtist, Studio.updateRecorderSettings(payload)),
    )
    .handle('fans', () => Effect.andThen(requireArtist, Studio.listFans)),
)

const AgentKeysHandlers = HttpApiBuilder.group(
  AudeticApi,
  'agentKeys',
  handlers =>
    handlers
      .handle('list', () => Effect.andThen(requireArtistSession, listAgentKeys))
      .handle('create', ({ payload }) =>
        Effect.andThen(requireArtistSession, createAgentKey(payload.name)),
      )
      .handle('revoke', ({ params }) =>
        Effect.andThen(requireArtistSession, revokeAgentKey(params.agentKeyId)),
      ),
)

export const ApiHandlers = Layer.mergeAll(
  SessionHandlers,
  PublicHandlers,
  StudioHandlers,
  AgentKeysHandlers,
)

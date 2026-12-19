import { Schema, pipe } from 'effect'
import { Route } from 'foldkit'
import { defineRouteUnion, literal, schemaSegment, slash } from 'foldkit/route'

import { SongId } from './shared/domain'

export const AppRoute = defineRouteUnion({
  Home: {},
  Capture: { maybeSongId: Schema.Option(SongId) },
  Library: {},
  Song: { songId: SongId },
  Stream: {},
  Listen: { songId: SongId },
  SignIn: {},
  Join: {},
  Settings: {},
  NotFound: { path: Schema.String },
})
export type AppRoute = typeof AppRoute.Type

export const homeRouter = pipe(Route.root, Route.mapTo(AppRoute.Home))

export const captureRouter = pipe(
  literal('capture'),
  Route.query(
    Schema.Struct({ maybeSongId: Schema.OptionFromOptionalKey(SongId) }),
  ),
  Route.mapTo(AppRoute.Capture),
)

export const libraryRouter = pipe(
  literal('songs'),
  Route.mapTo(AppRoute.Library),
)

export const songRouter = pipe(
  literal('songs'),
  slash(schemaSegment('songId', SongId)),
  Route.mapTo(AppRoute.Song),
)

export const streamRouter = pipe(
  literal('stream'),
  Route.mapTo(AppRoute.Stream),
)

export const listenRouter = pipe(
  literal('listen'),
  slash(schemaSegment('songId', SongId)),
  Route.mapTo(AppRoute.Listen),
)

export const signInRouter = pipe(
  literal('signin'),
  Route.mapTo(AppRoute.SignIn),
)

export const joinRouter = pipe(literal('join'), Route.mapTo(AppRoute.Join))

export const settingsRouter = pipe(
  literal('settings'),
  Route.mapTo(AppRoute.Settings),
)

const routeParser = Route.oneOf(
  songRouter,
  libraryRouter,
  captureRouter,
  streamRouter,
  listenRouter,
  signInRouter,
  joinRouter,
  settingsRouter,
  homeRouter,
)

export const urlToAppRoute = Route.parseUrlWithFallback(
  routeParser,
  AppRoute.NotFound,
)

export const isArtistRoute = (route: AppRoute): boolean =>
  AppRoute.match(route, {
    Home: () => false,
    Capture: () => true,
    Library: () => true,
    Song: () => true,
    Stream: () => false,
    Listen: () => false,
    SignIn: () => false,
    Join: () => false,
    Settings: () => true,
    NotFound: () => false,
  })

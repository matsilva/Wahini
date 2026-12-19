import { Effect, Match, Option, Schema, Stream } from 'effect'
import {
  Command,
  ManagedResource,
  Runtime,
  Subscription,
  Update,
} from 'foldkit'
import { Document, Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { UrlRequest, load, pushUrl, replaceUrl } from 'foldkit/navigation'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'
import { Url, toString as urlToString } from 'foldkit/url'

import { withApi } from './api'
import * as Deck from './deck'
import * as Join from './page/join'
import * as Library from './page/library'
import * as Settings from './page/settings'
import * as SignIn from './page/signIn'
import * as Song from './page/song'
import * as Stream_ from './page/stream'
import * as Player from './player'
import {
  AppRoute,
  captureRouter,
  homeRouter,
  isArtistRoute,
  joinRouter,
  libraryRouter,
  settingsRouter,
  signInRouter,
  songRouter,
  streamRouter,
  urlToAppRoute,
} from './route'
import { type SongId, Viewer, formatDuration } from './shared/domain'

export { AppRoute } from './route'

// MODEL

export const Session = defineTaggedUnion({
  Checking: {},
  Known: { viewer: Viewer },
})
export type Session = typeof Session.Type

export const Page = defineTaggedUnion({
  Blank: {},
  Deck: {},
  Library: { page: Library.Model },
  Song: { page: Song.Model },
  Stream: { page: Stream_.Model },
  SignIn: { page: SignIn.Model },
  Join: { page: Join.Model },
  Settings: { page: Settings.Model },
  NotFound: {},
})
export type Page = typeof Page.Type

export const Model = Schema.Struct({
  route: AppRoute,
  session: Session,
  page: Page,
  deck: Deck.Model,
  player: Player.Model,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  ClickedLink: { request: UrlRequest },
  ChangedUrl: { url: Url },
  ClickedSignOut: {},
  SucceededLoadSession: { viewer: Viewer },
  FailedLoadSession: {},
  CompletedSignOut: {},
  CompletedNavigate: {},
  AcquiredAudio: {},
  ReleasedAudio: {},
  FailedAcquireAudio: { reason: Schema.String },
  AcquiredMicrophone: {},
  ReleasedMicrophone: {},
  FailedAcquireMicrophone: { reason: Schema.String },
  GotDeckMessage: { message: Deck.Message },
  GotPlayerMessage: { message: Player.Message },
  GotLibraryMessage: { message: Library.Message },
  GotSongMessage: { message: Song.Message },
  GotStreamMessage: { message: Stream_.Message },
  GotSignInMessage: { message: SignIn.Message },
  GotJoinMessage: { message: Join.Message },
  GotSettingsMessage: { message: Settings.Message },
})
export type Message = typeof Message.Type

type Services = Player.AudioElementService | Deck.MicrophoneService
type UpdateReturn = Update.Return<Model, Message, Services>
type Step = Update.Step<Model, Message, Services>

// COMMAND

const LoadSession = Command.define('LoadSession', {
  messages: [Message.SucceededLoadSession, Message.FailedLoadSession],
  execute: withApi(client => client.session.current()).pipe(
    Effect.map(viewer => Message.SucceededLoadSession({ viewer })),
    Effect.orElseSucceed(() => Message.FailedLoadSession()),
  ),
})

const SignOut = Command.define('SignOut', {
  messages: [Message.CompletedSignOut],
  execute: withApi(client => client.session.signOut()).pipe(
    Effect.ignore,
    Effect.as(Message.CompletedSignOut()),
  ),
})

const NavigateInternal = Command.define('NavigateInternal', {
  args: { url: Schema.String },
  messages: [Message.CompletedNavigate],
  execute: ({ url }) =>
    pushUrl(url).pipe(Effect.as(Message.CompletedNavigate())),
})

const Redirect = Command.define('Redirect', {
  args: { url: Schema.String },
  messages: [Message.CompletedNavigate],
  execute: ({ url }) =>
    replaceUrl(url).pipe(Effect.as(Message.CompletedNavigate())),
})

const LoadExternal = Command.define('LoadExternal', {
  args: { href: Schema.String },
  messages: [Message.CompletedNavigate],
  execute: ({ href }) =>
    load(href).pipe(Effect.as(Message.CompletedNavigate())),
})

// PAGES

const viewerOf = (model: Model): Option.Option<Viewer> =>
  Session.match(model.session, {
    Checking: () => Option.none(),
    Known: ({ viewer }) => Option.some(viewer),
  })

const isArtist = (model: Model): boolean =>
  Option.exists(viewerOf(model), viewer => viewer._tag === 'Artist')

const withPage = (model: Model, page: Page): Model =>
  modifyFields(model, { page: () => page })

const enterPage = <ChildModel, ChildMessage>(
  model: Model,
  childInit: Update.Return<ChildModel, ChildMessage>,
  toPage: (childModel: ChildModel) => Page,
  toParentMessage: (message: ChildMessage) => Message,
): UpdateReturn =>
  Update.foldChildInit(childInit, {
    toParentModel: childModel => withPage(model, toPage(childModel)),
    toParentMessage,
  })

const enterDeck = (
  model: Model,
  maybeSongId: Option.Option<SongId>,
): UpdateReturn => {
  const deckEntry = Deck.informRouteEntered(model.deck, maybeSongId)
  return {
    model: modifyFields(withPage(model, Page.Deck()), {
      deck: () => deckEntry.model,
    }),
    commands: Command.mapMessages(deckEntry.commands, message =>
      Message.GotDeckMessage({ message }),
    ),
  }
}

const enterStream = (
  model: Model,
  maybeLinkedSongId: Option.Option<SongId>,
): UpdateReturn =>
  enterPage(
    model,
    Stream_.init(maybeLinkedSongId),
    page => Page.Stream({ page }),
    message => Message.GotStreamMessage({ message }),
  )

const redirectTo = (model: Model, url: string): UpdateReturn => ({
  model,
  commands: [Redirect({ url })],
})

const enterRoute = (model: Model, route: AppRoute): UpdateReturn => {
  const routed = modifyFields(model, { route: () => route })
  if (Option.isNone(viewerOf(routed))) {
    return { model: withPage(routed, Page.Blank()) }
  }
  if (!isArtist(routed) && isArtistRoute(route)) {
    return redirectTo(routed, signInRouter())
  }
  const isFan = Option.exists(viewerOf(routed), viewer => viewer._tag === 'Fan')

  return AppRoute.match<UpdateReturn>(route, {
    Home: () =>
      isArtist(routed)
        ? enterDeck(routed, Option.none())
        : enterStream(routed, Option.none()),
    Capture: ({ maybeSongId }) => enterDeck(routed, maybeSongId),
    Library: () =>
      enterPage(
        routed,
        Library.init(),
        page => Page.Library({ page }),
        message => Message.GotLibraryMessage({ message }),
      ),
    Song: ({ songId }) =>
      enterPage(
        routed,
        Song.init(songId),
        page => Page.Song({ page }),
        message => Message.GotSongMessage({ message }),
      ),
    Stream: () => enterStream(routed, Option.none()),
    Listen: ({ songId }) => enterStream(routed, Option.some(songId)),
    SignIn: () =>
      isArtist(routed) || isFan
        ? redirectTo(routed, homeRouter())
        : {
            model: withPage(routed, Page.SignIn({ page: SignIn.initModel() })),
          },
    Join: () =>
      isArtist(routed) || isFan
        ? redirectTo(routed, homeRouter())
        : { model: withPage(routed, Page.Join({ page: Join.initModel() })) },
    Settings: () =>
      enterPage(
        routed,
        Settings.init(),
        page => Page.Settings({ page }),
        message => Message.GotSettingsMessage({ message }),
      ),
    NotFound: () => ({ model: withPage(routed, Page.NotFound()) }),
  })
}

const knowViewer = (model: Model, viewer: Viewer): UpdateReturn => {
  const known = modifyFields(model, {
    session: () => Session.Known({ viewer }),
  })
  return viewer._tag === 'Artist'
    ? informDeck(known, Deck.informArtistSignedIn)
    : { model: known }
}

const signedIn = (model: Model, viewer: Viewer): UpdateReturn =>
  Update.combine(model, [
    stepModel => knowViewer(stepModel, viewer),
    stepModel => enterRoute(stepModel, AppRoute.Home()),
    stepModel => redirectTo(stepModel, homeRouter()),
  ])

// INIT

export const init: Runtime.RoutingApplicationInit<Model, Message> = (
  url: Url,
) => ({
  model: {
    route: urlToAppRoute(url),
    session: Session.Checking(),
    page: Page.Blank(),
    deck: Deck.initModel(),
    player: Player.initModel(),
  },
  commands: [LoadSession()],
})

// UPDATE

const playerFold = {
  read: (model: Model) => Option.some(model.player),
  write: (model: Model, nextPlayer: Player.Model) =>
    modifyFields(model, { player: () => nextPlayer }),
  toParentMessage: (message: Player.Message) =>
    Message.GotPlayerMessage({ message }),
}

const foldPlayer = Update.foldChild({ update: Player.update, ...playerFold })

const playQueue = Update.foldChild({
  update: (
    player: Player.Model,
    {
      queue,
      startIndex,
    }: { queue: ReadonlyArray<Player.Track>; startIndex: number },
  ) => Player.playQueue(player, queue, startIndex),
  ...playerFold,
})

const informPlayer = Update.foldChild({
  update: (
    player: Player.Model,
    inform: (player: Player.Model) => Player.UpdateReturn,
  ) => inform(player),
  ...playerFold,
})

const deckFold = {
  read: (model: Model) => Option.some(model.deck),
  write: (model: Model, nextDeck: Deck.Model) =>
    modifyFields(model, { deck: () => nextDeck }),
  toParentMessage: (message: Deck.Message) =>
    Message.GotDeckMessage({ message }),
  foldOutMessage: Deck.OutMessage.match<Step>({
    SavedTake:
      ({ songId }) =>
      model =>
        model.page._tag === 'Song' && model.page.page.songId === songId
          ? informSong(model, Song.informTakeSaved)
          : {
              model,
              commands: [NavigateInternal({ url: songRouter({ songId }) })],
            },
  }),
}

const foldDeck: (model: Model, message: Deck.Message) => UpdateReturn =
  Update.foldChild({ update: Deck.update, ...deckFold })

const informDeck = Update.foldChild({
  update: (deck: Deck.Model, inform: (deck: Deck.Model) => Deck.UpdateReturn) =>
    inform(deck),
  ...deckFold,
})

const foldLibrary = Update.foldChild({
  update: Library.update,
  read: (model: Model) =>
    model.page._tag === 'Library'
      ? Option.some(model.page.page)
      : Option.none(),
  write: (model, nextPage) => withPage(model, Page.Library({ page: nextPage })),
  toParentMessage: message => Message.GotLibraryMessage({ message }),
  foldOutMessage: Library.OutMessage.match<Step>({
    RequestedPlayback:
      ({ queue, startIndex }) =>
      model =>
        playQueue(model, { queue, startIndex }),
  }),
})

const songFold = {
  read: (model: Model) =>
    model.page._tag === 'Song' ? Option.some(model.page.page) : Option.none(),
  write: (model: Model, nextPage: Song.Model) =>
    withPage(model, Page.Song({ page: nextPage })),
  toParentMessage: (message: Song.Message) =>
    Message.GotSongMessage({ message }),
  foldOutMessage: Song.OutMessage.match<Step>({
    RequestedPlayback:
      ({ queue, startIndex }) =>
      model =>
        playQueue(model, { queue, startIndex }),
    GotRecorderMessage:
      ({ message }) =>
      model =>
        foldDeck(model, message),
  }),
}

const foldSong = Update.foldChild({ update: Song.update, ...songFold })

const informSong: (
  model: Model,
  inform: (song: Song.Model) => Song.UpdateReturn,
) => UpdateReturn = Update.foldChild({
  update: (song: Song.Model, inform: (song: Song.Model) => Song.UpdateReturn) =>
    inform(song),
  ...songFold,
})

const foldStream = Update.foldChild({
  update: Stream_.update,
  read: (model: Model) =>
    model.page._tag === 'Stream' ? Option.some(model.page.page) : Option.none(),
  write: (model, nextPage) => withPage(model, Page.Stream({ page: nextPage })),
  toParentMessage: message => Message.GotStreamMessage({ message }),
  foldOutMessage: Stream_.OutMessage.match<Step>({
    RequestedPlayback:
      ({ queue, startIndex }) =>
      model =>
        playQueue(model, { queue, startIndex }),
  }),
})

const foldSignIn = Update.foldChild({
  update: SignIn.update,
  read: (model: Model) =>
    model.page._tag === 'SignIn' ? Option.some(model.page.page) : Option.none(),
  write: (model, nextPage) => withPage(model, Page.SignIn({ page: nextPage })),
  toParentMessage: message => Message.GotSignInMessage({ message }),
  foldOutMessage: SignIn.OutMessage.match<Step>({
    SignedIn:
      ({ viewer }) =>
      model =>
        signedIn(model, viewer),
  }),
})

const foldJoin = Update.foldChild({
  update: Join.update,
  read: (model: Model) =>
    model.page._tag === 'Join' ? Option.some(model.page.page) : Option.none(),
  write: (model, nextPage) => withPage(model, Page.Join({ page: nextPage })),
  toParentMessage: message => Message.GotJoinMessage({ message }),
  foldOutMessage: Join.OutMessage.match<Step>({
    SignedIn:
      ({ viewer }) =>
      model =>
        signedIn(model, viewer),
  }),
})

const foldSettings = Update.foldChild({
  update: Settings.update,
  read: (model: Model) =>
    model.page._tag === 'Settings'
      ? Option.some(model.page.page)
      : Option.none(),
  write: (model, nextPage) =>
    withPage(model, Page.Settings({ page: nextPage })),
  toParentMessage: message => Message.GotSettingsMessage({ message }),
  foldOutMessage: Settings.OutMessage.match<Step>({
    SavedRecorderSettings:
      ({ settings }) =>
      model =>
        informDeck(model, deck =>
          Deck.informRecorderSettingsSaved(deck, settings),
        ),
  }),
})

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    ClickedLink: ({ request }) =>
      UrlRequest.match<UpdateReturn>(request, {
        Internal: ({ url }) => ({
          model,
          commands: [NavigateInternal({ url: urlToString(url) })],
        }),
        External: ({ href }) => ({ model, commands: [LoadExternal({ href })] }),
      }),

    ChangedUrl: ({ url }) => enterRoute(model, urlToAppRoute(url)),

    ClickedSignOut: () => ({ model, commands: [SignOut()] }),

    SucceededLoadSession: ({ viewer }) =>
      Update.combine(model, [
        stepModel => knowViewer(stepModel, viewer),
        stepModel => enterRoute(stepModel, stepModel.route),
      ]),

    FailedLoadSession: () =>
      enterRoute(
        modifyFields(model, {
          session: () => Session.Known({ viewer: Viewer.Visitor() }),
        }),
        model.route,
      ),

    CompletedSignOut: () => {
      const signedOut = modifyFields(model, {
        session: () => Session.Known({ viewer: Viewer.Visitor() }),
        deck: () => Deck.initModel(),
      })
      const entered = enterRoute(signedOut, AppRoute.Home())
      return {
        model: entered.model,
        commands: [
          ...(entered.commands ?? []),
          Redirect({ url: homeRouter() }),
        ],
      }
    },

    CompletedNavigate: () => ({ model }),

    AcquiredAudio: () => informPlayer(model, Player.informAudioAcquired),
    ReleasedAudio: () => informPlayer(model, Player.informAudioReleased),
    FailedAcquireAudio: ({ reason }) =>
      informPlayer(model, player => Player.informAudioFailed(player, reason)),
    AcquiredMicrophone: () => informDeck(model, Deck.informMicrophoneAcquired),
    ReleasedMicrophone: () => informDeck(model, Deck.informMicrophoneReleased),
    FailedAcquireMicrophone: ({ reason }) =>
      informDeck(model, deck => Deck.informMicrophoneFailed(deck, reason)),

    GotDeckMessage: ({ message }) => foldDeck(model, message),
    GotPlayerMessage: ({ message }) => foldPlayer(model, message),
    GotLibraryMessage: ({ message }) => foldLibrary(model, message),
    GotSongMessage: ({ message }) => foldSong(model, message),
    GotStreamMessage: ({ message }) => foldStream(model, message),
    GotSignInMessage: ({ message }) => foldSignIn(model, message),
    GotJoinMessage: ({ message }) => foldJoin(model, message),
    GotSettingsMessage: ({ message }) => foldSettings(model, message),
  })

// MANAGED RESOURCE

export const managedResources = ManagedResource.make<Model, Message>()(
  entry => ({
    audio: entry(Schema.Option(Schema.Null), {
      ...Player.audioResource,
      modelToMaybeRequirements: () => Option.some(null),
      onAcquired: () => Message.AcquiredAudio(),
      onReleased: () => Message.ReleasedAudio(),
      onAcquireError: error =>
        Message.FailedAcquireAudio({ reason: String(error) }),
    }),
    microphone: entry(Schema.Option(Schema.Null), {
      ...Deck.microphoneResource,
      modelToMaybeRequirements: model =>
        Deck.needsMicrophone(model.deck) ? Option.some(null) : Option.none(),
      onAcquired: () => Message.AcquiredMicrophone(),
      onReleased: () => Message.ReleasedMicrophone(),
      onAcquireError: error =>
        Message.FailedAcquireMicrophone({
          reason:
            typeof error === 'string' ? error : 'No microphone is available.',
        }),
    }),
  }),
)

// SUBSCRIPTION

export const subscriptions = Subscription.make<Model, Message, Services>()(
  entry => ({
    audioEvents: entry(
      { isAudioReady: Schema.Boolean },
      {
        modelToDependencies: model => ({
          isAudioReady: model.player.audio._tag === 'Ready',
        }),
        dependenciesToStream: ({ isAudioReady }) =>
          Stream.when(
            Stream.unwrap(
              Player.AudioElement.get.pipe(
                Effect.map(Player.streamAudioEvents),
                Effect.orElseSucceed(() => Stream.empty),
              ),
            ),
            Effect.sync(() => isAudioReady),
          ).pipe(Stream.map(message => Message.GotPlayerMessage({ message }))),
      },
    ),
    deckTicks: entry(
      { isMetering: Schema.Boolean },
      {
        modelToDependencies: model => ({
          isMetering: Deck.isMetering(model.deck),
        }),
        dependenciesToStream: ({ isMetering }) =>
          Stream.when(
            Deck.streamTicks,
            Effect.sync(() => isMetering),
          ).pipe(Stream.map(message => Message.GotDeckMessage({ message }))),
      },
    ),
    countInBeats: entry(
      { isCountingIn: Schema.Boolean },
      {
        modelToDependencies: model => ({
          isCountingIn: Deck.isCountingIn(model.deck),
        }),
        dependenciesToStream: ({ isCountingIn }) =>
          Stream.when(
            Deck.streamCountInBeats,
            Effect.sync(() => isCountingIn),
          ).pipe(Stream.map(message => Message.GotDeckMessage({ message }))),
      },
    ),
  }),
)

// VIEW

const navLink = (
  label: string,
  href: string,
  isActive: boolean,
  h: HtmlBuilder<Message>,
): Html =>
  h.a(
    [
      h.Href(href),
      h.Class(
        `label shrink-0 rounded-md px-2 py-1.5 transition-colors hover:text-ink sm:px-2.5 ${isActive ? 'bg-ink text-lcd-ink hover:text-lcd-ink' : ''}`,
      ),
      ...(isActive ? [h.AriaCurrent('page')] : []),
    ],
    [label],
  )

const recordingBadge = (model: Model, h: HtmlBuilder<Message>): Html => {
  const isRolling =
    model.deck.deck._tag === 'Recording' || model.deck.deck._tag === 'Paused'
  if (model.page._tag === 'Deck') {
    return h.empty
  }
  if (model.deck.deck._tag === 'CountingIn') {
    return h.a(
      [
        h.Href(captureRouter({ maybeSongId: model.deck.maybePresetSongId })),
        h.Class('chip border-signal text-signal'),
      ],
      [`Count-in ${model.deck.deck.remainingSeconds}`],
    )
  }
  if (!isRolling) {
    return h.empty
  }
  const elapsed =
    model.deck.deck._tag === 'Recording'
      ? model.deck.deck.accumulatedMs +
        Math.max(0, model.deck.clockMs - model.deck.deck.segmentStartedAt)
      : model.deck.deck._tag === 'Paused'
        ? model.deck.deck.accumulatedMs
        : 0
  return h.a(
    [
      h.Href(captureRouter({ maybeSongId: model.deck.maybePresetSongId })),
      h.Class('chip border-signal bg-signal text-white'),
    ],
    [
      `● ${model.deck.deck._tag === 'Paused' ? 'Paused' : 'Rec'} ${formatDuration(elapsed)}`,
    ],
  )
}

const navView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const route = model.route
  const links = Option.match(viewerOf(model), {
    onNone: () => [],
    onSome: viewer =>
      Viewer.match(viewer, {
        Artist: () => [
          navLink(
            'Capture',
            homeRouter(),
            route._tag === 'Home' || route._tag === 'Capture',
            h,
          ),
          navLink(
            'Songs',
            libraryRouter(),
            route._tag === 'Library' || route._tag === 'Song',
            h,
          ),
          navLink(
            'Public',
            streamRouter(),
            route._tag === 'Stream' || route._tag === 'Listen',
            h,
          ),
          navLink('Setup', settingsRouter(), route._tag === 'Settings', h),
        ],
        Fan: ({ fullName }) => [
          h.span([h.Class('label hidden sm:inline')], [`Hi, ${fullName}`]),
        ],
        Visitor: () => [
          navLink('Sign in', signInRouter(), route._tag === 'SignIn', h),
          navLink('Join', joinRouter(), route._tag === 'Join', h),
        ],
      }),
  })

  const isSignedIn = Option.exists(
    viewerOf(model),
    viewer => viewer._tag !== 'Visitor',
  )

  return h.header(
    [
      h.Class(
        'sticky top-0 z-20 border-b border-alu-dark/70 bg-alu/85 backdrop-blur',
      ),
    ],
    [
      h.nav(
        [
          h.AriaLabel('Main'),
          h.Class(
            'mx-auto flex max-w-5xl items-center gap-1 overflow-x-auto px-3 py-2.5 sm:gap-2 sm:px-4',
          ),
        ],
        [
          h.a(
            [
              h.Href(homeRouter()),
              h.AriaLabel('Audetic Takes home'),
              h.Class('mr-2 flex shrink-0 items-center gap-2'),
            ],
            [
              h.span([h.Class('size-3 rounded-full bg-signal')]),
              h.span(
                [
                  h.Class(
                    'hidden font-mono text-xs font-semibold tracking-[0.25em] sm:inline',
                  ),
                ],
                ['AUDETIC'],
              ),
              h.span([h.Class('label hidden sm:inline')], ['Takes']),
            ],
          ),
          recordingBadge(model, h),
          h.div(
            [h.Class('ml-auto flex shrink-0 items-center gap-0.5 sm:gap-1')],
            [
              ...links,
              isSignedIn
                ? h.button(
                    [
                      h.Type('button'),
                      h.Class('label shrink-0 px-2 py-1.5 hover:text-signal'),
                      h.AriaLabel('Sign out'),
                      h.OnClick(Message.ClickedSignOut()),
                    ],
                    [
                      h.span([h.Class('sm:hidden'), h.AriaHidden(true)], ['⏻']),
                      h.span([h.Class('hidden sm:inline')], ['Sign out']),
                    ],
                  )
                : h.empty,
            ],
          ),
        ],
      ),
    ],
  )
}

const notFoundView = (h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class('flex flex-col items-center gap-4 py-20 text-center')],
    [
      h.p([h.Class('font-mono text-6xl text-signal')], ['404']),
      h.p([h.Class('label')], ['No signal on this channel']),
      h.a([h.Href(homeRouter()), h.Class('key')], ['Go home']),
    ],
  )

const pageView = (model: Model, h: HtmlBuilder<Message>): Html =>
  Page.match(model.page, {
    Blank: () => h.p([h.Class('label py-20 text-center')], ['Tuning in…']),
    Deck: () =>
      h.submodel({
        slotId: 'deck',
        model: model.deck,
        view: Deck.view,
        toParentMessage: message => Message.GotDeckMessage({ message }),
      }),
    Library: ({ page }) =>
      h.submodel({
        slotId: 'library',
        model: page,
        view: Library.view,
        viewInputs: { isPlayerActive: model.player.queue.length > 0 },
        toParentMessage: message => Message.GotLibraryMessage({ message }),
      }),
    Song: ({ page }) =>
      h.submodel({
        slotId: 'song',
        model: page,
        view: Song.view,
        viewInputs: {
          isPlayerActive: model.player.queue.length > 0,
          deck: model.deck,
        },
        toParentMessage: message => Message.GotSongMessage({ message }),
      }),
    Stream: ({ page }) => {
      const viewer = Option.getOrElse(viewerOf(model), () => Viewer.Visitor())
      return h.submodel({
        slotId: 'stream',
        model: page,
        view: Stream_.view,
        viewInputs: { viewer, isPlayerActive: model.player.queue.length > 0 },
        toParentMessage: message => Message.GotStreamMessage({ message }),
      })
    },
    SignIn: ({ page }) =>
      h.submodel({
        slotId: 'signin',
        model: page,
        view: SignIn.view,
        toParentMessage: message => Message.GotSignInMessage({ message }),
      }),
    Join: ({ page }) =>
      h.submodel({
        slotId: 'join',
        model: page,
        view: Join.view,
        toParentMessage: message => Message.GotJoinMessage({ message }),
      }),
    Settings: ({ page }) =>
      h.submodel({
        slotId: 'settings',
        model: page,
        view: Settings.view,
        toParentMessage: message => Message.GotSettingsMessage({ message }),
      }),
    NotFound: () => notFoundView(h),
  })

const routeTitle = (model: Model): string =>
  Match.value(model.route).pipe(
    Match.tag('Home', () => (isArtist(model) ? 'Capture' : 'Listen')),
    Match.tag('Capture', () => 'Capture'),
    Match.tag('Library', () => 'Songs'),
    Match.tag('Song', () =>
      model.page._tag === 'Song'
        ? Option.match(
            Option.map(
              Option.fromNullOr(
                model.page.page.detail._tag === 'Success'
                  ? model.page.page.detail.data.song.title
                  : null,
              ),
              title => title,
            ),
            { onNone: () => 'Song', onSome: title => title },
          )
        : 'Song',
    ),
    Match.tag('Stream', () => 'Listen'),
    Match.tag('Listen', () =>
      model.page._tag === 'Stream'
        ? Option.getOrElse(
            Stream_.linkedSongTitle(model.page.page),
            () => 'Listen',
          )
        : 'Listen',
    ),
    Match.tag('SignIn', () => 'Sign in'),
    Match.tag('Join', () => 'Become a fan'),
    Match.tag('Settings', () => 'Settings'),
    Match.tag('NotFound', () => 'Not found'),
    Match.exhaustive,
  )

export const view = (model: Model, h: HtmlBuilder<Message>): Document => {
  const hasPlayer = model.player.queue.length > 0
  return {
    title: `${routeTitle(model)} · Audetic Takes`,
    body: h.div(
      [h.Class('flex min-h-dvh flex-col')],
      [
        navView(model, h),
        // NOTE: main fills the screen below the nav, so a page can dock its
        // controls at the bottom (thumb reach) and let a display take the
        // spare height instead of leaving it empty.
        h.main(
          [
            h.Class(
              `mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 pt-4 ${hasPlayer ? 'pb-44' : 'pb-6'}`,
            ),
          ],
          [pageView(model, h)],
        ),
        h.submodel({
          slotId: 'player',
          model: model.player,
          view: Player.view,
          toParentMessage: message => Message.GotPlayerMessage({ message }),
        }),
      ],
    ),
  }
}

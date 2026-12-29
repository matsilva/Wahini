import { Array, Effect, Option, Schema, String } from 'effect'
import { AsyncData, Command, Submodel, type Update } from 'foldkit'
import * as Dom from 'foldkit/dom'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { modifyFields } from 'foldkit/struct'

import { describeFailure, withApi } from '../api'
import { linkIconView } from '../linkIcons'
import { Track } from '../player'
import { joinRouter } from '../route'
import {
  LinkShare,
  ShareLinkOutcome,
  linkShareAfter,
  shareSongLink,
} from '../shareLink'
import {
  Catalog,
  type Profile,
  type ProfileLink,
  PublicTrack,
  type PublicTrack as PublicTrackType,
  SongId,
  TakeId,
  type Viewer,
  findPublicTrack,
  formatDuration,
  publicTracks,
} from '../shared/domain'
import { linkDisplayName, linkPlatform } from '../shared/links'
import { asyncView, indexLabel } from '../ui'

// MODEL

const CatalogData = AsyncData.Schema(Catalog, Schema.String)

// The share button of one song: only one link is handed out at a time.
export const SongShare = Schema.Struct({ songId: SongId, share: LinkShare })
export type SongShare = typeof SongShare.Type

export const Model = Schema.Struct({
  catalog: CatalogData.schema,
  maybeLinkedSongId: Schema.Option(SongId),
  maybeSongShare: Schema.Option(SongShare),
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  ClickedPlay: { takeId: TakeId },
  ClickedPlayEverything: {},
  SucceededLoadCatalog: { catalog: Catalog },
  FailedLoadCatalog: { reason: Schema.String },
  CompletedScrollToLinkedSong: {},
  ClickedShareSong: { songId: SongId, title: Schema.String },
  CompletedShareSongLink: { songId: SongId, outcome: ShareLinkOutcome },
  FailedShareSongLink: { songId: SongId, reason: Schema.String },
})
export type Message = typeof Message.Type

export const OutMessage = defineMessageUnion({
  RequestedPlayback: { queue: Schema.Array(Track), startIndex: Schema.Number },
})
export type OutMessage = typeof OutMessage.Type

// COMMAND

const LoadCatalog = Command.define('LoadCatalog', {
  messages: [Message.SucceededLoadCatalog, Message.FailedLoadCatalog],
  execute: withApi(client => client.public.catalog()).pipe(
    Effect.map(catalog => Message.SucceededLoadCatalog({ catalog })),
    Effect.catch(error =>
      Effect.succeed(
        Message.FailedLoadCatalog({ reason: describeFailure(error) }),
      ),
    ),
  ),
})

export const trackElementId = (songId: SongId): string => `track-${songId}`

export const ScrollToLinkedSong = Command.define('ScrollToLinkedSong', {
  args: { songId: SongId },
  messages: [Message.CompletedScrollToLinkedSong],
  execute: ({ songId }) =>
    Dom.scrollIntoViewAfterPaint(`#${trackElementId(songId)}`, {
      block: 'center',
    }).pipe(Effect.ignore, Effect.as(Message.CompletedScrollToLinkedSong())),
})

export const ShareSongLink = Command.define('ShareSongLink', {
  args: { songId: SongId, title: Schema.String },
  messages: [Message.CompletedShareSongLink, Message.FailedShareSongLink],
  execute: ({ songId, title }) =>
    shareSongLink(songId, title).pipe(
      Effect.map(outcome =>
        Message.CompletedShareSongLink({ songId, outcome }),
      ),
      Effect.catch(error =>
        Effect.succeed(
          Message.FailedShareSongLink({ songId, reason: error.message }),
        ),
      ),
    ),
})

// INIT

// NOTE: A song link (/listen/<songId>) opens this page on that song.
export const init = (
  maybeLinkedSongId: Option.Option<SongId>,
): Update.Return<Model, Message> => ({
  model: {
    catalog: CatalogData.Loading(),
    maybeLinkedSongId,
    maybeSongShare: Option.none(),
  },
  commands: [LoadCatalog()],
})

// UPDATE

export type UpdateReturn = Update.ReturnWithOutMessage<
  Model,
  Message,
  OutMessage
>

const playableQueue = (catalog: Catalog): ReadonlyArray<Track> => {
  const toTracks = (detail: string, tracks: ReadonlyArray<PublicTrackType>) =>
    Array.getSomes(
      Array.map(tracks, track =>
        PublicTrack.match(track, {
          Playable: ({ takeId, title, maybeDurationMs }) =>
            Option.some({ takeId, title, detail, maybeDurationMs }),
          ComingSoon: () => Option.none(),
        }),
      ),
    )
  return [
    ...Array.flatMap(catalog.albums, ({ album, tracks }) =>
      toTracks(`${catalog.profile.name} · ${album.title}`, tracks),
    ),
    ...toTracks(`${catalog.profile.name} · Single`, catalog.singles),
  ]
}

const linkedTrack = (
  catalog: Catalog,
  maybeLinkedSongId: Option.Option<SongId>,
): Option.Option<PublicTrackType> =>
  Option.flatMap(maybeLinkedSongId, songId => findPublicTrack(catalog, songId))

export const linkedSongTitle = (model: Model): Option.Option<string> =>
  Option.map(
    Option.flatMap(AsyncData.getData(model.catalog), catalog =>
      linkedTrack(catalog, model.maybeLinkedSongId),
    ),
    track => track.title,
  )

const shareTitle = (model: Model, title: string): string =>
  Option.match(AsyncData.getData(model.catalog), {
    onNone: () => title,
    onSome: catalog =>
      String.isEmpty(catalog.profile.name)
        ? title
        : `${title} · ${catalog.profile.name}`,
  })

const withShareOf = (
  model: Model,
  songId: SongId,
  share: LinkShare,
): UpdateReturn => ({
  model: Option.exists(
    model.maybeSongShare,
    songShare => songShare.songId === songId,
  )
    ? modifyFields(model, {
        maybeSongShare: () => Option.some({ songId, share }),
      })
    : model,
})

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    ClickedPlay: ({ takeId }) =>
      Option.match(AsyncData.getData(model.catalog), {
        onNone: () => ({ model }),
        onSome: catalog => {
          const queue = playableQueue(catalog)
          return Option.match(
            Array.findFirstIndex(queue, track => track.takeId === takeId),
            {
              onNone: () => ({ model }),
              onSome: startIndex => ({
                model,
                outMessage: OutMessage.RequestedPlayback({ queue, startIndex }),
              }),
            },
          )
        },
      }),

    ClickedPlayEverything: () =>
      Option.match(AsyncData.getData(model.catalog), {
        onNone: () => ({ model }),
        onSome: catalog => {
          const queue = playableQueue(catalog)
          return Array.isReadonlyArrayEmpty(queue)
            ? { model }
            : {
                model,
                outMessage: OutMessage.RequestedPlayback({
                  queue,
                  startIndex: 0,
                }),
              }
        },
      }),

    SucceededLoadCatalog: ({ catalog }) => {
      const loaded = modifyFields(model, {
        catalog: () => CatalogData.Success({ data: catalog }),
      })
      return Option.match(linkedTrack(catalog, model.maybeLinkedSongId), {
        onNone: () => ({ model: loaded }),
        onSome: ({ songId }) => ({
          model: loaded,
          commands: [ScrollToLinkedSong({ songId })],
        }),
      })
    },

    FailedLoadCatalog: ({ reason }) => ({
      model: modifyFields(model, {
        catalog: () => CatalogData.Failure({ error: reason }),
      }),
    }),

    CompletedScrollToLinkedSong: () => ({ model }),

    ClickedShareSong: ({ songId, title }) =>
      Option.exists(
        model.maybeSongShare,
        ({ share }) => share._tag === 'Sharing',
      )
        ? { model }
        : {
            model: modifyFields(model, {
              maybeSongShare: () =>
                Option.some({ songId, share: LinkShare.Sharing() }),
            }),
            commands: [
              ShareSongLink({ songId, title: shareTitle(model, title) }),
            ],
          },

    CompletedShareSongLink: ({ songId, outcome }) =>
      withShareOf(model, songId, linkShareAfter(outcome)),

    FailedShareSongLink: ({ songId, reason }) =>
      withShareOf(model, songId, LinkShare.Failed({ reason })),
  })

// VIEW

interface TrackContext {
  readonly maybeLinkedSongId: Option.Option<SongId>
  readonly maybeSongShare: Option.Option<SongShare>
}

const shareOf = (context: TrackContext, songId: SongId): LinkShare =>
  Option.match(
    Option.filter(
      context.maybeSongShare,
      songShare => songShare.songId === songId,
    ),
    { onNone: () => LinkShare.Idle(), onSome: ({ share }) => share },
  )

const shareButtonView = (
  songId: SongId,
  title: string,
  share: LinkShare,
  h: HtmlBuilder<Message>,
): Html =>
  h.button(
    [
      h.Type('button'),
      h.Class(
        `flex size-9 shrink-0 items-center justify-center rounded-md font-mono text-sm hover:text-signal disabled:opacity-50 ${share._tag === 'Copied' ? 'text-signal' : 'text-ink-faint'}`,
      ),
      h.AriaLabel(`Share ${title}`),
      h.Title('Share a link to this song'),
      h.Disabled(share._tag === 'Sharing'),
      h.OnClick(Message.ClickedShareSong({ songId, title })),
    ],
    [share._tag === 'Copied' ? '✓' : '↗'],
  )

const shareStatusView = (share: LinkShare, h: HtmlBuilder<Message>): Html =>
  LinkShare.match(share, {
    Idle: () => h.empty,
    Sharing: () => h.empty,
    Copied: () =>
      h.p(
        [h.Role('status'), h.Class('pb-2 pl-9 text-xs text-ink-soft')],
        ['Link copied. Paste it anywhere to share this song.'],
      ),
    Failed: ({ reason }) =>
      h.p(
        [h.Role('alert'), h.Class('pb-2 pl-9 text-xs break-all text-signal')],
        [reason],
      ),
  })

const trackRowClass = (isLinked: boolean): string =>
  `-mx-2 rounded-md px-2 ${isLinked ? 'bg-signal/10 ring-1 ring-signal/40' : ''}`

const trackView = (
  track: PublicTrackType,
  index: number,
  context: TrackContext,
  h: HtmlBuilder<Message>,
): Html => {
  const isLinked = Option.contains(context.maybeLinkedSongId, track.songId)
  const share = shareOf(context, track.songId)
  return PublicTrack.match(track, {
    Playable: ({ songId, takeId, title, maybeDurationMs }) =>
      h.keyed('li')(
        songId,
        [h.Id(trackElementId(songId)), h.Class(trackRowClass(isLinked))],
        [
          h.div(
            [h.Class('flex items-center gap-1')],
            [
              h.button(
                [
                  h.Type('button'),
                  h.Class(
                    'group flex min-w-0 flex-1 items-center gap-3 py-2 text-left',
                  ),
                  ...(isLinked ? [h.AriaCurrent('true')] : []),
                  h.OnClick(Message.ClickedPlay({ takeId })),
                ],
                [
                  h.span(
                    [
                      h.Class(
                        'w-6 font-mono text-xs text-ink-faint group-hover:hidden',
                      ),
                    ],
                    [indexLabel(index)],
                  ),
                  h.span(
                    [
                      h.Class('hidden w-6 text-signal group-hover:inline'),
                      h.AriaHidden(true),
                    ],
                    ['▶'],
                  ),
                  h.span(
                    [h.Class('flex-1 truncate group-hover:text-signal')],
                    [title],
                  ),
                  h.span(
                    [h.Class('font-mono text-xs text-ink-faint')],
                    [
                      Option.match(maybeDurationMs, {
                        onNone: () => '',
                        onSome: formatDuration,
                      }),
                    ],
                  ),
                ],
              ),
              shareButtonView(songId, title, share, h),
            ],
          ),
          shareStatusView(share, h),
        ],
      ),
    ComingSoon: ({ songId, title }) =>
      h.keyed('li')(
        songId,
        [h.Id(trackElementId(songId)), h.Class(trackRowClass(isLinked))],
        [
          h.div(
            [h.Class('flex items-center gap-1')],
            [
              h.div(
                [
                  h.Class(
                    'flex min-w-0 flex-1 items-center gap-3 py-2 text-ink-faint',
                  ),
                  h.AriaDisabled(true),
                ],
                [
                  h.span(
                    [h.Class('w-6 font-mono text-xs')],
                    [indexLabel(index)],
                  ),
                  h.span([h.Class('flex-1 truncate')], [title]),
                  h.span([h.Class('chip')], ['Soon']),
                ],
              ),
              shareButtonView(songId, title, share, h),
            ],
          ),
          shareStatusView(share, h),
        ],
      ),
  })
}

const trackListView = (
  tracks: ReadonlyArray<PublicTrackType>,
  context: TrackContext,
  h: HtmlBuilder<Message>,
): Html =>
  h.ol(
    [h.Class('divide-y divide-alu-dark')],
    Array.map(tracks, (track, index) => trackView(track, index, context, h)),
  )

// NOTE: Says what became of the song a link pointed to when there is nothing
// to play: a teaser, or a song that is not (or no longer) public.
const linkedNoticeView = (
  catalog: Catalog,
  maybeLinkedSongId: Option.Option<SongId>,
  h: HtmlBuilder<Message>,
): Html =>
  Option.match(maybeLinkedSongId, {
    onNone: () => h.empty,
    onSome: songId =>
      Option.match(findPublicTrack(catalog, songId), {
        onNone: () =>
          h.p(
            [h.Role('status'), h.Class('panel px-4 py-3 text-sm')],
            ['That song isn’t out right now. Here’s everything that is.'],
          ),
        onSome: track =>
          PublicTrack.match(track, {
            Playable: () => h.empty,
            ComingSoon: ({ title }) =>
              h.p(
                [h.Role('status'), h.Class('panel px-4 py-3 text-sm')],
                [`“${title}” is coming soon.`],
              ),
          }),
      }),
  })

const dockButtonsView = (
  catalog: Catalog,
  maybeLinkedSongId: Option.Option<SongId>,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> => {
  const playAll = (className: string, label: string) =>
    h.button(
      [
        h.Type('button'),
        h.Class(className),
        h.OnClick(Message.ClickedPlayEverything()),
      ],
      [label],
    )
  return Option.match(
    Option.flatMap(linkedTrack(catalog, maybeLinkedSongId), track =>
      PublicTrack.match(track, {
        Playable: playable => Option.some(playable),
        ComingSoon: () => Option.none(),
      }),
    ),
    {
      onNone: () => [
        playAll('key key-signal h-12 w-full text-sm', '▶ Play all'),
      ],
      onSome: ({ takeId, title }) => [
        h.button(
          [
            h.Type('button'),
            h.Class('key key-signal h-12 min-w-0 flex-1 text-sm'),
            h.OnClick(Message.ClickedPlay({ takeId })),
          ],
          [h.span([h.Class('truncate')], [`▶ Play ${title}`])],
        ),
        playAll('key h-12 shrink-0 px-4 text-sm', 'All'),
      ],
    },
  )
}

// NOTE: One slim line under the music. The nav already offers Sign in.
// NOTE: Lives in the display's top row, so a visitor sees it first.
const fanCallView = (viewer: Viewer, h: HtmlBuilder<Message>): Html =>
  viewer._tag === 'Visitor'
    ? h.a(
        [
          h.Href(joinRouter()),
          h.Class('text-lcd-ink hover:text-signal'),
          h.Title('Hear new songs first'),
        ],
        ['Become a fan →'],
      )
    : h.empty

// A decorative level meter, like a recorder's display at rest. Bar heights
// come from the artist's name, so each artist's page has its own shape and it
// never changes between visits.
const METER_BARS = 56

const meterView = (seed: string, h: HtmlBuilder<Message>): Html => {
  const codes = Array.map(globalThis.Array.from(seed || '·'), character =>
    character.charCodeAt(0),
  )
  const heights = Array.makeBy(METER_BARS, index => {
    const code = codes[index % codes.length] ?? 0
    const wave = Math.sin((index + code) * 0.55) * 0.5 + 0.5
    return 12 + Math.round(wave * 60 + ((code * (index + 3)) % 28))
  })
  // NOTE: The bars sit in an absolutely positioned layer, so their percentage
  // heights resolve against the meter's flexed height.
  return h.div(
    [h.Class('relative min-h-12 flex-1'), h.AriaHidden(true)],
    [
      h.div(
        [h.Class('absolute inset-0 flex items-end gap-[2px] opacity-70')],
        Array.map(heights, (height, index) =>
          h.span([
            h.Class(
              `flex-1 rounded-[1px] ${index % 7 === 0 ? 'bg-signal' : 'bg-lcd-ink/25'}`,
            ),
            h.Style({ height: `${Math.min(height, 100) * 0.8}%` }),
          ]),
        ),
      ),
    ],
  )
}

// The band photo takes the meter's place in the display when there is one.
const photoView = (
  photoUrl: string,
  name: string,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Class(
        'relative min-h-36 flex-1 overflow-hidden rounded-md sm:min-h-44',
      ),
    ],
    [
      h.img([
        h.Src(photoUrl),
        h.Alt(name),
        h.Decoding('async'),
        h.Class('absolute inset-0 size-full object-cover'),
      ]),
    ],
  )

const displayVisualView = (profile: Profile, h: HtmlBuilder<Message>): Html =>
  Option.match(profile.maybePhotoUrl, {
    onNone: () => meterView(profile.name, h),
    onSome: photoUrl => photoView(photoUrl, profile.name, h),
  })

// The artist's links as a row of icons in the display. An email link is for
// booking, so it opens the mail app instead of a new tab.
const linksView = (
  links: ReadonlyArray<ProfileLink>,
  h: HtmlBuilder<Message>,
): Html =>
  Array.match(links, {
    onEmpty: () => h.empty,
    onNonEmpty: nonEmptyLinks =>
      h.ul(
        [h.Class('mt-3 flex flex-wrap gap-1'), h.AriaLabel('Links')],
        Array.map(nonEmptyLinks, link => {
          const platform = linkPlatform(link.url)
          const name = linkDisplayName(link)
          return h.keyed('li')(
            link.url,
            [],
            [
              h.a(
                [
                  h.Href(link.url),
                  ...(platform === 'Email'
                    ? []
                    : [h.Target('_blank'), h.Rel('noopener noreferrer me')]),
                  h.AriaLabel(name),
                  h.Title(name),
                  h.Class(
                    'flex size-9 items-center justify-center rounded-md text-lcd-ink/80 ring-1 ring-lcd-ink/15 hover:text-signal hover:ring-signal/60',
                  ),
                ],
                [linkIconView(platform, 'size-[18px]', h)],
              ),
            ],
          )
        }),
      ),
  })

const aboutView = (profile: Profile, h: HtmlBuilder<Message>): Html =>
  String.isEmpty(profile.bio)
    ? h.empty
    : h.section(
        [h.Class('panel px-4 py-3'), h.AriaLabelledBy('about-heading')],
        [
          h.h2(
            [h.Id('about-heading'), h.Class('font-medium tracking-tight')],
            ['About'],
          ),
          h.p(
            [
              h.Class(
                'mt-2 text-sm leading-relaxed whitespace-pre-line text-ink-soft',
              ),
            ],
            [profile.bio],
          ),
        ],
      )

const catalogView = (
  model: Model,
  catalog: Catalog,
  viewer: Viewer,
  isPlayerActive: boolean,
  h: HtmlBuilder<Message>,
): Html => {
  const context: TrackContext = {
    maybeLinkedSongId: model.maybeLinkedSongId,
    maybeSongShare: model.maybeSongShare,
  }
  const isEmpty =
    Array.isReadonlyArrayEmpty(catalog.albums) &&
    Array.isReadonlyArrayEmpty(catalog.singles)
  const albumCount = catalog.albums.length
  const playableCount = Array.filter(
    publicTracks(catalog),
    track => track._tag === 'Playable',
  ).length
  const stats = Array.join(
    Array.filter(
      [
        albumCount > 0
          ? `${albumCount} ${albumCount === 1 ? 'album' : 'albums'}`
          : '',
        `${playableCount} ${playableCount === 1 ? 'track' : 'tracks'}`,
      ],
      String.isNonEmpty,
    ),
    ' · ',
  )

  return h.div(
    [h.Class('flex flex-1 flex-col gap-4')],
    [
      // DISPLAY: the device's screen. It takes the spare height (up to about
      // a third of the screen), so a short catalog fills the page with
      // something worth looking at instead of empty space.
      h.header(
        [h.Class('lcd flex min-h-44 flex-1 flex-col gap-4 p-4 sm:max-h-96')],
        [
          h.div(
            [
              h.Class(
                'flex items-center justify-between gap-3 text-[11px] uppercase tracking-[0.2em]',
              ),
            ],
            [
              h.span([h.Class('text-lcd-dim')], ['Now streaming']),
              fanCallView(viewer, h),
            ],
          ),
          displayVisualView(catalog.profile, h),
          h.div(
            [h.Class('min-w-0')],
            [
              h.h1(
                [
                  h.Class(
                    'font-sans text-3xl font-medium leading-tight tracking-tight sm:text-4xl',
                  ),
                ],
                [catalog.profile.name],
              ),
              catalog.profile.tagline === ''
                ? h.empty
                : h.p(
                    [h.Class('mt-1 text-sm opacity-70')],
                    [catalog.profile.tagline],
                  ),
              isEmpty
                ? h.empty
                : h.p(
                    [
                      h.Class(
                        'mt-2 text-[11px] uppercase tracking-[0.2em] opacity-60',
                      ),
                    ],
                    [stats],
                  ),
              linksView(catalog.profile.links, h),
            ],
          ),
        ],
      ),
      linkedNoticeView(catalog, model.maybeLinkedSongId, h),
      isEmpty
        ? h.p([h.Class('label py-10 text-center')], ['New music soon'])
        : h.empty,
      ...Array.map(catalog.albums, ({ album, tracks }) =>
        h.section(
          [h.Class('panel px-4 py-3'), h.AriaLabel(album.title)],
          [
            h.div(
              [h.Class('flex items-baseline justify-between gap-3')],
              [
                h.h2([h.Class('font-medium tracking-tight')], [album.title]),
                h.span([h.Class('label')], [`${tracks.length} tracks`]),
              ],
            ),
            trackListView(tracks, context, h),
          ],
        ),
      ),
      Array.isReadonlyArrayEmpty(catalog.singles)
        ? h.empty
        : h.section(
            [h.Class('panel px-4 py-3'), h.AriaLabel('Singles')],
            [
              h.h2([h.Class('font-medium tracking-tight')], ['Singles']),
              trackListView(catalog.singles, context, h),
            ],
          ),
      aboutView(catalog.profile, h),
      // DOCK: Play all stays in thumb reach while the list scrolls (sticky).
      // Once something plays, the player bar takes this spot with its own
      // transport, so the dock steps aside.
      isEmpty || playableCount === 0 || isPlayerActive
        ? h.empty
        : h.div(
            [
              h.Class(
                'sticky bottom-0 z-10 -mx-4 mt-auto border-t border-alu-dark/70 bg-alu/85 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur',
              ),
            ],
            [
              h.div(
                [h.Class('flex gap-2')],
                dockButtonsView(catalog, model.maybeLinkedSongId, h),
              ),
            ],
          ),
    ],
  )
}

export interface ViewInputs {
  readonly viewer: Viewer
  readonly isPlayerActive: boolean
}

export const view = Submodel.defineView<Model, Message, ViewInputs>(
  (model, { viewer, isPlayerActive }, h): Html =>
    asyncView(
      model.catalog,
      catalog => catalogView(model, catalog, viewer, isPlayerActive, h),
      h,
    ),
)

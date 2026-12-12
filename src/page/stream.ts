import { Array, Effect, Option, Schema, String } from 'effect'
import { AsyncData, Command, Submodel, type Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { modifyFields } from 'foldkit/struct'

import { describeFailure, withApi } from '../api'
import { Track } from '../player'
import { joinRouter } from '../route'
import {
  Catalog,
  PublicTrack,
  type PublicTrack as PublicTrackType,
  TakeId,
  type Viewer,
  formatDuration,
} from '../shared/domain'
import { asyncView, indexLabel } from '../ui'

// MODEL

const CatalogData = AsyncData.Schema(Catalog, Schema.String)

export const Model = Schema.Struct({ catalog: CatalogData.schema })
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  ClickedPlay: { takeId: TakeId },
  ClickedPlayEverything: {},
  SucceededLoadCatalog: { catalog: Catalog },
  FailedLoadCatalog: { reason: Schema.String },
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

// INIT

export const init = (): Update.Return<Model, Message> => ({
  model: { catalog: CatalogData.Loading() },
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
          Playable: ({ takeId, title }) =>
            Option.some({ takeId, title, detail }),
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

    SucceededLoadCatalog: ({ catalog }) => ({
      model: modifyFields(model, {
        catalog: () => CatalogData.Success({ data: catalog }),
      }),
    }),

    FailedLoadCatalog: ({ reason }) => ({
      model: modifyFields(model, {
        catalog: () => CatalogData.Failure({ error: reason }),
      }),
    }),
  })

// VIEW

const trackView = (
  track: PublicTrackType,
  index: number,
  h: HtmlBuilder<Message>,
): Html =>
  PublicTrack.match(track, {
    Playable: ({ songId, takeId, title, maybeDurationMs }) =>
      h.keyed('li')(
        songId,
        [],
        [
          h.button(
            [
              h.Type('button'),
              h.Class('group flex w-full items-center gap-3 py-2 text-left'),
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
        ],
      ),
    ComingSoon: ({ songId, title }) =>
      h.keyed('li')(
        songId,
        [
          h.Class('flex items-center gap-3 py-2 text-ink-faint'),
          h.AriaDisabled(true),
        ],
        [
          h.span([h.Class('w-6 font-mono text-xs')], [indexLabel(index)]),
          h.span([h.Class('flex-1 truncate')], [title]),
          h.span([h.Class('chip')], ['Soon']),
        ],
      ),
  })

const trackListView = (
  tracks: ReadonlyArray<PublicTrackType>,
  h: HtmlBuilder<Message>,
): Html =>
  h.ol(
    [h.Class('divide-y divide-alu-dark')],
    Array.map(tracks, (track, index) => trackView(track, index, h)),
  )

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

const catalogView = (
  catalog: Catalog,
  viewer: Viewer,
  isPlayerActive: boolean,
  h: HtmlBuilder<Message>,
): Html => {
  const isEmpty =
    Array.isReadonlyArrayEmpty(catalog.albums) &&
    Array.isReadonlyArrayEmpty(catalog.singles)
  const albumCount = catalog.albums.length
  const allTracks = [
    ...Array.flatMap(catalog.albums, ({ tracks }) => tracks),
    ...catalog.singles,
  ]
  const playableCount = Array.filter(
    allTracks,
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
              h.span(
                [h.Class('flex items-center gap-2 text-signal')],
                [
                  h.span([
                    h.Class('size-1.5 rounded-full bg-signal'),
                    h.AriaHidden(true),
                  ]),
                  'Now streaming',
                ],
              ),
              fanCallView(viewer, h),
            ],
          ),
          meterView(catalog.profile.name, h),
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
            ],
          ),
        ],
      ),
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
            trackListView(tracks, h),
          ],
        ),
      ),
      Array.isReadonlyArrayEmpty(catalog.singles)
        ? h.empty
        : h.section(
            [h.Class('panel px-4 py-3'), h.AriaLabel('Singles')],
            [
              h.h2([h.Class('font-medium tracking-tight')], ['Singles']),
              trackListView(catalog.singles, h),
            ],
          ),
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
              h.button(
                [
                  h.Type('button'),
                  h.Class('key key-signal h-12 w-full text-sm'),
                  h.OnClick(Message.ClickedPlayEverything()),
                ],
                ['▶ Play all'],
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
      catalog => catalogView(catalog, viewer, isPlayerActive, h),
      h,
    ),
)

import { Array, Effect, Option, Schema } from 'effect'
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
const fanCallView = (viewer: Viewer, h: HtmlBuilder<Message>): Html =>
  viewer._tag === 'Visitor'
    ? h.a(
        [
          h.Href(joinRouter()),
          h.Class(
            'group flex items-center justify-between gap-3 border-t border-alu-dark pt-3',
          ),
        ],
        [
          h.span([h.Class('text-sm text-ink-soft')], ['Hear new songs first']),
          h.span(
            [h.Class('label group-hover:text-signal')],
            ['Become a fan →'],
          ),
        ],
      )
    : h.empty

const catalogView = (
  catalog: Catalog,
  viewer: Viewer,
  h: HtmlBuilder<Message>,
): Html => {
  const isEmpty =
    Array.isReadonlyArrayEmpty(catalog.albums) &&
    Array.isReadonlyArrayEmpty(catalog.singles)
  return h.div(
    [h.Class('flex flex-col gap-4')],
    [
      h.header(
        [h.Class('flex items-end justify-between gap-3 pt-2')],
        [
          h.div(
            [h.Class('min-w-0')],
            [
              h.p([h.Class('label')], ['Now streaming']),
              h.h1(
                [
                  h.Class(
                    'truncate text-2xl font-medium leading-tight tracking-tight sm:text-3xl',
                  ),
                ],
                [catalog.profile.name],
              ),
              catalog.profile.tagline === ''
                ? h.empty
                : h.p(
                    [h.Class('truncate text-sm text-ink-soft')],
                    [catalog.profile.tagline],
                  ),
            ],
          ),
          isEmpty
            ? h.empty
            : h.button(
                [
                  h.Type('button'),
                  h.Class('key key-signal size-12 shrink-0 px-0'),
                  h.AriaLabel('Play all'),
                  h.OnClick(Message.ClickedPlayEverything()),
                ],
                ['▶'],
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
      fanCallView(viewer, h),
    ],
  )
}

export interface ViewInputs {
  readonly viewer: Viewer
}

export const view = Submodel.defineView<Model, Message, ViewInputs>(
  (model, { viewer }, h): Html =>
    asyncView(model.catalog, catalog => catalogView(catalog, viewer, h), h),
)

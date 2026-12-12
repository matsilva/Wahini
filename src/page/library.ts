import { Array, Effect, Option, Order, Schema } from 'effect'
import { AsyncData, Command, Submodel, type Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import { describeFailure, withApi } from '../api'
import { Track } from '../player'
import { captureRouter, songRouter } from '../route'
import {
  AlbumId,
  Library,
  type Song,
  type SongWithTakes,
  type Take,
  formatDuration,
  formatTakeNumber,
} from '../shared/domain'
import { asyncView, dockView, releaseMarkView } from '../ui'

// DOMAIN

export const primaryTakeOf = (
  song: Song,
  takes: ReadonlyArray<Take>,
): Option.Option<Take> =>
  Option.orElse(
    Option.flatMap(song.maybePrimaryTakeId, primaryTakeId =>
      Array.findFirst(takes, take => take.id === primaryTakeId),
    ),
    () => Array.last(takes),
  )

export const takeTrack = (song: Song, take: Take): Track => ({
  takeId: take.id,
  title: song.title,
  detail: Option.contains(song.maybePrimaryTakeId, take.id)
    ? `${formatTakeNumber(take.number)} · Primary`
    : Option.match(take.maybeLabel, {
        onNone: () => formatTakeNumber(take.number),
        onSome: label => `${formatTakeNumber(take.number)} · ${label}`,
      }),
})

const LibraryData = AsyncData.Schema(Library, Schema.String)

export const Filter = defineTaggedUnion({
  Primary: {},
  AllTakes: {},
  Album: { albumId: AlbumId },
})
export type Filter = typeof Filter.Type

const byTrackNumber = Order.mapInput(Order.Number, (entry: SongWithTakes) =>
  Option.getOrElse(entry.song.maybeTrackNumber, () => 0),
)

const visibleSongs = (
  library: Library,
  filter: Filter,
): ReadonlyArray<SongWithTakes> =>
  Filter.match(filter, {
    Primary: () => library.songs,
    AllTakes: () => library.songs,
    Album: ({ albumId }) =>
      Array.sort(
        Array.filter(library.songs, entry =>
          Option.contains(entry.song.maybeAlbumId, albumId),
        ),
        byTrackNumber,
      ),
  })

const queueFor = (
  songs: ReadonlyArray<SongWithTakes>,
  filter: Filter,
): ReadonlyArray<Track> =>
  filter._tag === 'AllTakes'
    ? Array.flatMap(songs, ({ song, takes }) =>
        Array.map(takes, take => takeTrack(song, take)),
      )
    : Array.getSomes(
        Array.map(songs, ({ song, takes }) =>
          Option.map(primaryTakeOf(song, takes), take => takeTrack(song, take)),
        ),
      )

// MODEL

export const Model = Schema.Struct({
  library: LibraryData.schema,
  filter: Filter,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  SelectedFilter: { value: Schema.String },
  ClickedPlayAll: {},
  ClickedPlayTake: { takeId: Schema.String },
  SucceededLoadLibrary: { library: Library },
  FailedLoadLibrary: { reason: Schema.String },
})
export type Message = typeof Message.Type

export const OutMessage = defineMessageUnion({
  RequestedPlayback: { queue: Schema.Array(Track), startIndex: Schema.Number },
})
export type OutMessage = typeof OutMessage.Type

// COMMAND

const LoadLibrary = Command.define('LoadLibrary', {
  messages: [Message.SucceededLoadLibrary, Message.FailedLoadLibrary],
  execute: withApi(client => client.studio.library()).pipe(
    Effect.map(library => Message.SucceededLoadLibrary({ library })),
    Effect.catch(error =>
      Effect.succeed(
        Message.FailedLoadLibrary({ reason: describeFailure(error) }),
      ),
    ),
  ),
})

// INIT

export const init = (): Update.Return<Model, Message> => ({
  model: { library: LibraryData.Loading(), filter: Filter.Primary() },
  commands: [LoadLibrary()],
})

// UPDATE

export type UpdateReturn = Update.ReturnWithOutMessage<
  Model,
  Message,
  OutMessage
>

const parseFilter = (value: string): Filter =>
  value === 'all'
    ? Filter.AllTakes()
    : value.startsWith('album:')
      ? Filter.Album({ albumId: AlbumId.make(value.slice('album:'.length)) })
      : Filter.Primary()

const filterValue = (filter: Filter): string =>
  Filter.match(filter, {
    Primary: () => 'primary',
    AllTakes: () => 'all',
    Album: ({ albumId }) => `album:${albumId}`,
  })

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    SelectedFilter: ({ value }) => ({
      model: modifyFields(model, { filter: () => parseFilter(value) }),
    }),

    ClickedPlayAll: () =>
      Option.match(AsyncData.getData(model.library), {
        onNone: () => ({ model }),
        onSome: library => {
          const queue = queueFor(
            visibleSongs(library, model.filter),
            model.filter,
          )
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

    ClickedPlayTake: ({ takeId }) =>
      Option.match(AsyncData.getData(model.library), {
        onNone: () => ({ model }),
        onSome: library => {
          const queue = queueFor(
            visibleSongs(library, model.filter),
            model.filter,
          )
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

    SucceededLoadLibrary: ({ library }) => ({
      model: modifyFields(model, {
        library: () => LibraryData.Success({ data: library }),
      }),
    }),

    FailedLoadLibrary: ({ reason }) => ({
      model: modifyFields(model, {
        library: () => LibraryData.Failure({ error: reason }),
      }),
    }),
  })

// VIEW

const takeRowView = (song: Song, take: Take, h: HtmlBuilder<Message>): Html =>
  h.keyed('li')(
    take.id,
    [
      h.Class(
        'flex items-center gap-3 py-1 pl-3 font-mono text-[11px] uppercase tracking-[0.15em]',
      ),
    ],
    [
      h.button(
        [
          h.Type('button'),
          h.Class('key size-8 min-h-0 shrink-0 px-0 text-[10px]'),
          h.AriaLabel(`Play ${song.title} ${formatTakeNumber(take.number)}`),
          h.OnClick(Message.ClickedPlayTake({ takeId: take.id })),
        ],
        ['▶'],
      ),
      h.span(
        [h.Class('shrink-0 whitespace-nowrap')],
        [formatTakeNumber(take.number)],
      ),
      Option.contains(song.maybePrimaryTakeId, take.id)
        ? h.span(
            [h.Class('shrink-0 whitespace-nowrap text-signal')],
            ['★ Primary'],
          )
        : h.empty,
      h.span(
        [h.Class('min-w-0 truncate normal-case tracking-normal text-ink-soft')],
        [Option.getOrElse(take.maybeLabel, () => '')],
      ),
      h.span(
        [h.Class('ml-auto shrink-0 text-ink-faint')],
        [
          Option.match(take.maybeDurationMs, {
            onNone: () => '--:--',
            onSome: formatDuration,
          }),
        ],
      ),
    ],
  )

const songRowView = (
  entry: SongWithTakes,
  albumTitles: ReadonlyMap<string, string>,
  filter: Filter,
  h: HtmlBuilder<Message>,
): Html => {
  const { song, takes } = entry
  const maybePrimary = primaryTakeOf(song, takes)
  const maybeAlbumTitle = Option.flatMap(song.maybeAlbumId, albumId =>
    Option.fromUndefinedOr(albumTitles.get(albumId)),
  )
  return h.keyed('li')(
    song.id,
    [h.Class('py-2')],
    [
      h.div(
        [h.Class('flex items-center gap-3')],
        [
          Option.match(maybePrimary, {
            onNone: () =>
              h.span([h.Class('key size-9 shrink-0 px-0 opacity-40')], ['–']),
            onSome: take =>
              h.button(
                [
                  h.Type('button'),
                  h.Class('key size-9 min-h-0 shrink-0 px-0 text-xs'),
                  h.AriaLabel(`Play ${song.title}`),
                  h.OnClick(Message.ClickedPlayTake({ takeId: take.id })),
                ],
                ['▶'],
              ),
          }),
          h.a(
            [
              h.Href(songRouter({ songId: song.id })),
              h.Class('group flex min-w-0 flex-1 flex-col'),
            ],
            [
              h.span(
                [h.Class('truncate group-hover:text-signal')],
                [song.title],
              ),
              h.span(
                [
                  h.Class(
                    'flex min-w-0 items-center gap-2 font-mono text-[10px] uppercase tracking-[0.15em] text-ink-faint',
                  ),
                ],
                [
                  releaseMarkView(song.status, h),
                  h.span(
                    [h.Class('shrink-0 whitespace-nowrap')],
                    [`${takes.length} TK`],
                  ),
                  Option.match(maybeAlbumTitle, {
                    onNone: () => h.empty,
                    onSome: title =>
                      h.span([h.Class('truncate')], [`· ${title}`]),
                  }),
                ],
              ),
            ],
          ),
          h.a(
            [
              h.Href(captureRouter({ maybeSongId: Option.some(song.id) })),
              h.Class('key size-9 min-h-0 shrink-0 px-0'),
              h.AriaLabel(`Record a new take of ${song.title}`),
            ],
            ['+'],
          ),
        ],
      ),
      filter._tag === 'AllTakes' && Array.isReadonlyArrayNonEmpty(takes)
        ? h.ul(
            [h.Class('mt-1 ml-[1.1rem] border-l border-alu-dark')],
            Array.map(takes, take => takeRowView(song, take, h)),
          )
        : h.empty,
    ],
  )
}

// DISPLAY: counts and the listening filter, like a recorder's screen.
const displayView = (
  model: Model,
  library: Library,
  h: HtmlBuilder<Message>,
): Html => {
  const count = (status: string) =>
    Array.filter(library.songs, ({ song }) => song.status === status).length
  const segment = (value: string, label: string, isActive: boolean) =>
    h.button(
      [
        h.Type('button'),
        h.Class(
          `whitespace-nowrap rounded-md px-2.5 py-1.5 ${isActive ? 'bg-lcd-ink text-lcd' : 'text-lcd-ink/70 hover:text-lcd-ink'}`,
        ),
        h.AriaPressed(isActive ? 'true' : 'false'),
        h.OnClick(Message.SelectedFilter({ value })),
      ],
      [label],
    )
  const isAlbum =
    model.filter._tag !== 'Primary' && model.filter._tag !== 'AllTakes'
  return h.header(
    [
      h.Class(
        'lcd flex flex-col gap-3 p-4 text-[11px] uppercase tracking-[0.2em]',
      ),
    ],
    [
      h.div(
        [h.Class('flex items-center justify-between gap-3')],
        [
          h.h1(
            [h.Class('flex items-center gap-2 text-signal')],
            [
              h.span([
                h.Class('size-1.5 rounded-full bg-signal'),
                h.AriaHidden(true),
              ]),
              'Library',
            ],
          ),
          h.span(
            [h.Class('opacity-60')],
            [`${library.songs.length} songs · ${library.albums.length} albums`],
          ),
        ],
      ),
      h.p(
        [h.Class('flex flex-wrap gap-x-3 gap-y-1 opacity-80')],
        [
          h.span([h.Class('text-signal')], [`${count('Released')} out`]),
          h.span([], [`${count('Shadow')} teased`]),
          h.span([h.Class('opacity-70')], [`${count('Private')} private`]),
        ],
      ),
      h.div(
        [h.Class('flex items-center gap-1')],
        [
          segment('primary', 'Primary', model.filter._tag === 'Primary'),
          segment('all', 'All takes', model.filter._tag === 'AllTakes'),
          h.select(
            [
              h.Class(
                `ml-auto max-w-36 min-w-0 cursor-pointer appearance-none truncate rounded-md bg-transparent py-1.5 pl-2 text-right uppercase tracking-[0.2em] ${isAlbum ? 'text-signal' : 'text-lcd-ink/70'}`,
              ),
              h.AriaLabel('Listen to an album'),
              h.OnChange(value => Message.SelectedFilter({ value })),
            ],
            [
              h.option(
                [
                  h.Value(isAlbum ? filterValue(model.filter) : ''),
                  h.Selected(!isAlbum),
                  h.Disabled(true),
                ],
                ['Album ▾'],
              ),
              ...Array.map(library.albums, album =>
                h.option(
                  [
                    h.Value(`album:${album.id}`),
                    h.Selected(
                      filterValue(model.filter) === `album:${album.id}`,
                    ),
                  ],
                  [album.title],
                ),
              ),
            ],
          ),
        ],
      ),
    ],
  )
}

const libraryView = (
  model: Model,
  library: Library,
  isPlayerActive: boolean,
  h: HtmlBuilder<Message>,
): Html => {
  const songs = visibleSongs(library, model.filter)
  const albumTitles = new Map<string, string>(
    Array.map(library.albums, album => [album.id, album.title]),
  )
  return h.div(
    [h.Class('flex flex-1 flex-col gap-4')],
    [
      displayView(model, library, h),
      h.section(
        [h.Class('panel px-3 py-1')],
        [
          Array.match(songs, {
            onEmpty: () =>
              h.div(
                [h.Class('flex flex-col items-center gap-3 py-12 text-center')],
                [h.p([h.Class('label')], ['Nothing here yet'])],
              ),
            onNonEmpty: nonEmptySongs =>
              h.ol(
                [h.Class('divide-y divide-alu-dark')],
                Array.map(nonEmptySongs, entry =>
                  songRowView(entry, albumTitles, model.filter, h),
                ),
              ),
          }),
        ],
      ),
      dockView(
        isPlayerActive,
        [
          h.a(
            [
              h.Href(captureRouter({ maybeSongId: Option.none() })),
              h.Class('key key-ink h-12 flex-1 text-sm'),
            ],
            ['● New idea'],
          ),
          Array.isReadonlyArrayEmpty(songs) || isPlayerActive
            ? h.empty
            : h.button(
                [
                  h.Type('button'),
                  h.Class('key key-signal h-12 flex-1 text-sm'),
                  h.OnClick(Message.ClickedPlayAll()),
                ],
                ['▶ Play'],
              ),
        ],
        h,
      ),
    ],
  )
}

export interface ViewInputs {
  readonly isPlayerActive: boolean
}

export const view = Submodel.defineView<Model, Message, ViewInputs>(
  (model, { isPlayerActive }, h): Html =>
    asyncView(
      model.library,
      library => libraryView(model, library, isPlayerActive, h),
      h,
    ),
)

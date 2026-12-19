import { Array, Effect, Option, Order, Schema } from 'effect'
import { AsyncData, Command, Submodel, Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import * as Listbox from '@foldkit/ui/listbox'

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
  maybeDurationMs: take.maybeDurationMs,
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
  scopeMenu: Listbox.Model,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  SelectedFilter: { value: Schema.String },
  ClickedPlayAll: {},
  ClickedPlayTake: { takeId: Schema.String },
  SucceededLoadLibrary: { library: Library },
  FailedLoadLibrary: { reason: Schema.String },
  GotScopeMenuMessage: { message: Listbox.Message },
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
  model: {
    library: LibraryData.Loading(),
    filter: Filter.Primary(),
    scopeMenu: Listbox.init({ id: 'library-scope' }),
  },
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

// The scope menu's items are filter values: 'primary', 'all', 'album:<id>'.
const ScopeMenu = Listbox.create<string>()

const foldScopeMenu = Update.foldChild({
  update: ScopeMenu.update,
  read: (model: Model) => Option.some(model.scopeMenu),
  write: (model, nextScopeMenu) =>
    modifyFields(model, { scopeMenu: () => nextScopeMenu }),
  toParentMessage: message => Message.GotScopeMenuMessage({ message }),
  foldOutMessage:
    ({ value }: Listbox.Selected) =>
    (model: Model): UpdateReturn => ({
      model: modifyFields(model, { filter: () => parseFilter(value) }),
    }),
})

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    GotScopeMenuMessage: ({ message: menuMessage }) =>
      foldScopeMenu(model, menuMessage),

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
  // Inside one album's view, repeating its name on every row adds nothing.
  const isAlbumView = filter._tag !== 'Primary' && filter._tag !== 'AllTakes'
  const maybeAlbumTitle = isAlbumView
    ? Option.none<string>()
    : Option.flatMap(song.maybeAlbumId, albumId =>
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

// DISPLAY: one line that answers "what am I looking at, and how many?" The
// whole display is the scope menu's button (all songs, every take, or one
// album); the count is of what is listed. Release breakdowns live on the
// Public page. The menu opens below in the same LCD style.
const displayView = (
  model: Model,
  library: Library,
  visibleCount: number,
  h: HtmlBuilder<Message>,
): Html => {
  const albumTitle = (value: string): string =>
    Option.getOrElse(
      Option.map(
        Array.findFirst(library.albums, album => `album:${album.id}` === value),
        album => album.title,
      ),
      () => 'Album',
    )
  const labelOf = (value: string): string =>
    value === 'primary'
      ? 'All songs'
      : value === 'all'
        ? 'Every take'
        : albumTitle(value)
  const current = filterValue(model.filter)
  const items = [
    'primary',
    'all',
    ...Array.map(library.albums, album => `album:${album.id}`),
  ]
  return h.submodel({
    slotId: model.scopeMenu.id,
    model: model.scopeMenu,
    view: ScopeMenu.view,
    viewInputs: {
      items,
      maybeSelectedValue: Option.some(current),
      ariaLabel: `Show: ${labelOf(current)}`,
      className: 'relative',
      buttonClassName:
        'lcd flex w-full items-center gap-3 px-4 py-3 text-left text-[11px] uppercase tracking-[0.2em]',
      buttonContent: h.span(
        [h.Class('flex w-full min-w-0 items-center gap-3')],
        [
          h.span([
            h.Class('size-1.5 shrink-0 rounded-full bg-signal'),
            h.AriaHidden(true),
          ]),
          h.span(
            [h.Class('min-w-0 truncate text-signal')],
            [`${labelOf(current)} ▾`],
          ),
          h.span([h.Class('ml-auto shrink-0 opacity-60')], [`${visibleCount}`]),
        ],
      ),
      anchor: { placement: 'bottom-start', gap: 6 },
      itemsClassName:
        'lcd z-30 w-[calc(100vw-2rem)] p-1.5 sm:w-80 text-[11px] uppercase tracking-[0.2em] outline-none',
      itemsScrollClassName: 'max-h-[60dvh] overflow-y-auto',
      itemGroupKey: item => (item.startsWith('album:') ? 'albums' : 'views'),
      groupToHeading: group =>
        group === 'albums'
          ? {
              content: h.span([], ['Albums']),
              className: 'px-3 pt-3 pb-1 text-[10px] opacity-50',
            }
          : undefined,
      itemToConfig: (item, { isActive, isSelected }) => ({
        className: `flex cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 ${
          isActive ? 'bg-lcd-ink/10' : ''
        } ${isSelected ? 'text-signal' : 'text-lcd-ink'}`,
        content: h.span(
          [h.Class('flex w-full min-w-0 items-center gap-3')],
          [
            h.span([
              h.Class(
                `size-1.5 shrink-0 rounded-full ${isSelected ? 'bg-signal' : ''}`,
              ),
              h.AriaHidden(true),
            ]),
            h.span([h.Class('min-w-0 truncate')], [labelOf(item)]),
          ],
        ),
      }),
    },
    toParentMessage: message => Message.GotScopeMenuMessage({ message }),
  })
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
      displayView(model, library, songs.length, h),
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

import { Array, Effect, Option, Schema } from 'effect'
import { AsyncData, Command, Submodel, Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import { describeFailure, withApi } from '../api'
import { appVersion, changelogUrl } from '../appVersion'
import { streamRouter } from '../route'
import { Fan, Profile } from '../shared/domain'
import { asyncView, formatDate } from '../ui'
import * as AgentAccess from './agentAccess'

// MODEL

const FansData = AsyncData.Schema(Schema.Array(Fan), Schema.String)

export const ProfileForm = defineTaggedUnion({
  Loading: {},
  Editing: { name: Schema.String, tagline: Schema.String },
  Saving: { name: Schema.String, tagline: Schema.String },
  Failed: { reason: Schema.String },
})
export type ProfileForm = typeof ProfileForm.Type

export const Section = Schema.Literals(['Profile', 'Fans', 'Agents'])
export type Section = typeof Section.Type

export const Model = Schema.Struct({
  section: Section,
  savedProfile: Schema.Option(Profile),
  profile: ProfileForm,
  maybeSavedNotice: Schema.Option(Schema.String),
  fans: FansData.schema,
  agentAccess: AgentAccess.Model,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  SelectedSection: { section: Section },
  ChangedName: { value: Schema.String },
  ChangedTagline: { value: Schema.String },
  SubmittedProfile: {},
  SucceededLoadProfile: { profile: Profile },
  FailedLoadProfile: { reason: Schema.String },
  SucceededSaveProfile: { profile: Profile },
  FailedSaveProfile: { reason: Schema.String },
  SucceededLoadFans: { fans: Schema.Array(Fan) },
  FailedLoadFans: { reason: Schema.String },
  GotAgentAccessMessage: { message: AgentAccess.Message },
})
export type Message = typeof Message.Type

// COMMAND

const LoadProfile = Command.define('LoadProfile', {
  messages: [Message.SucceededLoadProfile, Message.FailedLoadProfile],
  execute: withApi(client => client.public.catalog()).pipe(
    Effect.map(catalog =>
      Message.SucceededLoadProfile({ profile: catalog.profile }),
    ),
    Effect.catch(error =>
      Effect.succeed(
        Message.FailedLoadProfile({ reason: describeFailure(error) }),
      ),
    ),
  ),
})

const SaveProfile = Command.define('SaveProfile', {
  args: { profile: Profile },
  messages: [Message.SucceededSaveProfile, Message.FailedSaveProfile],
  execute: ({ profile }) =>
    withApi(client => client.studio.updateProfile({ payload: profile })).pipe(
      Effect.map(saved => Message.SucceededSaveProfile({ profile: saved })),
      Effect.catch(error =>
        Effect.succeed(
          Message.FailedSaveProfile({ reason: describeFailure(error) }),
        ),
      ),
    ),
})

const LoadFans = Command.define('LoadFans', {
  messages: [Message.SucceededLoadFans, Message.FailedLoadFans],
  execute: withApi(client => client.studio.fans()).pipe(
    Effect.map(fans => Message.SucceededLoadFans({ fans })),
    Effect.catch(error =>
      Effect.succeed(
        Message.FailedLoadFans({ reason: describeFailure(error) }),
      ),
    ),
  ),
})

// INIT

const toGotAgentAccessMessage = (message: AgentAccess.Message): Message =>
  Message.GotAgentAccessMessage({ message })

export const init = (): Update.Return<Model, Message> => {
  const agentAccessInit = AgentAccess.init()
  return {
    model: {
      section: 'Profile',
      savedProfile: Option.none(),
      profile: ProfileForm.Loading(),
      maybeSavedNotice: Option.none(),
      fans: FansData.Loading(),
      agentAccess: agentAccessInit.model,
    },
    commands: [
      LoadProfile(),
      LoadFans(),
      ...Command.mapMessages(
        agentAccessInit.commands ?? [],
        toGotAgentAccessMessage,
      ),
    ],
  }
}

// UPDATE

export type UpdateReturn = Update.Return<Model, Message>

const editing = (
  model: Model,
  modify: (form: { name: string; tagline: string }) => {
    name: string
    tagline: string
  },
): Model =>
  ProfileForm.match(model.profile, {
    Editing: form =>
      modifyFields(model, {
        profile: () => ProfileForm.Editing(modify(form)),
        maybeSavedNotice: () => Option.none(),
      }),
    Loading: () => model,
    Saving: () => model,
    Failed: () => model,
  })

const foldAgentAccess = Update.foldChild({
  update: AgentAccess.update,
  read: (model: Model) => Option.some(model.agentAccess),
  write: (model, nextAgentAccess) =>
    modifyFields(model, { agentAccess: () => nextAgentAccess }),
  toParentMessage: toGotAgentAccessMessage,
})

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    SelectedSection: ({ section }) => ({
      model: modifyFields(model, { section: () => section }),
    }),
    ChangedName: ({ value }) => ({
      model: editing(model, form => ({ ...form, name: value })),
    }),
    ChangedTagline: ({ value }) => ({
      model: editing(model, form => ({ ...form, tagline: value })),
    }),
    SubmittedProfile: () =>
      model.profile._tag === 'Editing'
        ? {
            model: modifyFields(model, {
              profile: () =>
                ProfileForm.Saving({
                  name:
                    model.profile._tag === 'Editing' ? model.profile.name : '',
                  tagline:
                    model.profile._tag === 'Editing'
                      ? model.profile.tagline
                      : '',
                }),
            }),
            commands: [
              SaveProfile({
                profile: {
                  name: model.profile.name,
                  tagline: model.profile.tagline,
                },
              }),
            ],
          }
        : { model },
    SucceededLoadProfile: ({ profile }) => ({
      model: modifyFields(model, {
        savedProfile: () => Option.some(profile),
        profile: () => ProfileForm.Editing(profile),
      }),
    }),
    FailedLoadProfile: ({ reason }) => ({
      model: modifyFields(model, {
        profile: () => ProfileForm.Failed({ reason }),
      }),
    }),
    SucceededSaveProfile: ({ profile }) => ({
      model: modifyFields(model, {
        savedProfile: () => Option.some(profile),
        profile: () => ProfileForm.Editing(profile),
        maybeSavedNotice: () => Option.some('Saved · public page updated'),
      }),
    }),
    FailedSaveProfile: ({ reason }) =>
      ProfileForm.match<UpdateReturn>(model.profile, {
        Saving: ({ name, tagline }) => ({
          model: modifyFields(model, {
            profile: () => ProfileForm.Editing({ name, tagline }),
            maybeSavedNotice: () => Option.some(reason),
          }),
        }),
        Editing: () => ({ model }),
        Loading: () => ({ model }),
        Failed: () => ({ model }),
      }),
    SucceededLoadFans: ({ fans }) => ({
      model: modifyFields(model, {
        fans: () => FansData.Success({ data: fans }),
      }),
    }),
    FailedLoadFans: ({ reason }) => ({
      model: modifyFields(model, {
        fans: () => FansData.Failure({ error: reason }),
      }),
    }),
    GotAgentAccessMessage: ({ message: agentAccessMessage }) =>
      foldAgentAccess(model, agentAccessMessage),
  })

// VIEW
// Device face (see AGENTS.md "Layout rules"): the display shows who you are
// on your public page and the counts that matter; one section shows at a
// time below it, so nothing important ends up a long scroll away.

const profileFormView = (
  model: Model,
  name: string,
  tagline: string,
  isSaving: boolean,
  h: HtmlBuilder<Message>,
): Html => {
  const isDirty = Option.match(model.savedProfile, {
    onNone: () => true,
    onSome: saved => saved.name !== name || saved.tagline !== tagline,
  })
  return h.form(
    [
      h.Class('panel flex flex-col gap-4 p-4'),
      h.OnSubmit(Message.SubmittedProfile()),
    ],
    [
      h.div(
        [h.Class('flex flex-col gap-1.5')],
        [
          h.label(
            [h.Class('label'), h.For('profile-name')],
            ['Artist or band name'],
          ),
          h.input([
            h.Id('profile-name'),
            h.Class('field text-lg'),
            h.Value(name),
            h.Autocomplete('off'),
            h.OnInput(value => Message.ChangedName({ value })),
          ]),
        ],
      ),
      h.div(
        [h.Class('flex flex-col gap-1.5')],
        [
          h.label([h.Class('label'), h.For('profile-tagline')], ['Tagline']),
          h.input([
            h.Id('profile-tagline'),
            h.Class('field'),
            h.Placeholder('One line about the music'),
            h.Value(tagline),
            h.Autocomplete('off'),
            h.OnInput(value => Message.ChangedTagline({ value })),
          ]),
        ],
      ),
      h.div(
        [h.Class('flex items-center gap-3')],
        [
          h.button(
            [
              h.Type('submit'),
              h.Class('key key-signal'),
              h.Disabled(isSaving || !isDirty),
            ],
            [isSaving ? 'Saving…' : 'Save'],
          ),
          Option.match(model.maybeSavedNotice, {
            onNone: () =>
              h.span(
                [h.Class('label')],
                [isDirty ? 'Unsaved changes' : 'Shown on your public page'],
              ),
            onSome: notice =>
              h.span([h.Class('label'), h.AriaLive('polite')], [notice]),
          }),
        ],
      ),
    ],
  )
}

const mailingLine = (fan: Fan): Option.Option<string> =>
  Option.map(fan.maybeMailingAddress, address =>
    [address.city, address.country].filter(part => part !== '').join(', '),
  )

const fanRowView = (fan: Fan, h: HtmlBuilder<Message>): Html =>
  h.keyed('li')(
    fan.id,
    [h.Class('flex flex-col gap-0.5 py-3')],
    [
      h.div(
        [h.Class('flex items-baseline justify-between gap-3')],
        [
          h.span([h.Class('min-w-0 truncate font-medium')], [fan.fullName]),
          h.span(
            [
              h.Class(
                'shrink-0 font-mono text-[10px] uppercase tracking-[0.15em] text-ink-faint',
              ),
            ],
            [`Joined ${formatDate(fan.createdAt)}`],
          ),
        ],
      ),
      h.a(
        [
          h.Href(`mailto:${fan.email}`),
          h.Class('truncate text-sm text-ink-soft hover:text-signal'),
        ],
        [fan.email],
      ),
      h.span(
        [
          h.Class(
            'truncate font-mono text-[10px] uppercase tracking-[0.15em] text-ink-faint',
          ),
        ],
        [
          [
            `@${fan.username}`,
            ...Option.toArray(fan.maybePhone),
            ...Option.toArray(mailingLine(fan)),
          ].join(' · '),
        ],
      ),
    ],
  )

const fansView = (fans: ReadonlyArray<Fan>, h: HtmlBuilder<Message>): Html =>
  Array.match(fans, {
    onEmpty: () =>
      h.div(
        [h.Class('panel flex flex-col items-center gap-3 px-4 py-12')],
        [
          h.p([h.Class('label')], ['No fans yet']),
          h.a(
            [h.Href(streamRouter()), h.Class('key')],
            ['Share your public page →'],
          ),
        ],
      ),
    onNonEmpty: nonEmptyFans =>
      h.section(
        [h.Class('panel px-4 py-1')],
        [
          h.ul(
            [h.Class('divide-y divide-alu-dark')],
            Array.map(nonEmptyFans, fan => fanRowView(fan, h)),
          ),
        ],
      ),
  })

const keyCount = (model: Model): Option.Option<number> =>
  Option.map(AsyncData.getData(model.agentAccess.keys), keys => keys.length)

const fanCount = (model: Model): Option.Option<number> =>
  Option.map(AsyncData.getData(model.fans), fans => fans.length)

const displayView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const shown = ProfileForm.match(model.profile, {
    Editing: ({ name, tagline }) => Option.some({ name, tagline }),
    Saving: ({ name, tagline }) => Option.some({ name, tagline }),
    Loading: () => Option.none(),
    Failed: () => Option.none(),
  })
  return h.header(
    [h.Class('lcd flex flex-col gap-3 p-4')],
    [
      h.div(
        [
          h.Class(
            'flex items-center justify-between gap-3 text-[11px] uppercase tracking-[0.2em]',
          ),
        ],
        [
          h.span(
            [h.Class('text-lcd-dim')],
            [
              'Setup · ',
              h.a(
                [
                  h.Href(changelogUrl),
                  h.Target('_blank'),
                  h.Rel('noopener noreferrer'),
                  h.Class('hover:text-signal'),
                  h.Title('What’s new'),
                ],
                [`v${appVersion} ↗`],
              ),
            ],
          ),
          h.a(
            [h.Href(streamRouter()), h.Class('text-lcd-dim hover:text-signal')],
            ['Public page →'],
          ),
        ],
      ),
      h.div(
        [h.Class('flex flex-col gap-1')],
        [
          h.h1(
            [
              h.Class(
                'font-sans text-2xl font-medium leading-tight tracking-tight',
              ),
            ],
            [
              Option.match(shown, {
                onNone: () => '—',
                onSome: ({ name }) => (name === '' ? 'Untitled artist' : name),
              }),
            ],
          ),
          Option.match(shown, {
            onNone: () => h.empty,
            onSome: ({ tagline }) =>
              tagline === ''
                ? h.p([h.Class('text-sm opacity-40')], ['No tagline yet'])
                : h.p([h.Class('text-sm opacity-70')], [tagline]),
          }),
        ],
      ),
    ],
  )
}

const sectionsView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const countOf: Record<Section, string> = {
    Profile: '',
    Fans: Option.match(fanCount(model), {
      onNone: () => '',
      onSome: n => `${n}`,
    }),
    Agents: Option.match(keyCount(model), {
      onNone: () => '',
      onSome: n => `${n}`,
    }),
  }
  return h.div(
    [
      h.Class('grid grid-cols-3 gap-1 rounded-xl border border-alu-dark p-1'),
      h.Role('tablist'),
    ],
    Array.map(['Profile', 'Fans', 'Agents'] as const, section =>
      h.button(
        [
          h.Type('button'),
          h.Role('tab'),
          h.AriaSelected(model.section === section),
          h.Class(
            `flex items-center justify-center gap-2 rounded-lg py-2 font-mono text-[11px] uppercase tracking-[0.2em] ${
              model.section === section
                ? 'bg-ink text-lcd-ink'
                : 'text-ink-soft hover:text-ink'
            }`,
          ),
          h.OnClick(Message.SelectedSection({ section })),
        ],
        [
          section,
          countOf[section] === ''
            ? h.empty
            : h.span([h.Class('opacity-60')], [countOf[section]]),
        ],
      ),
    ),
  )
}

export const view = Submodel.defineView<Model, Message>((model, h): Html =>
  h.div(
    [h.Class('flex flex-col gap-3')],
    [
      displayView(model, h),
      sectionsView(model, h),
      model.section === 'Profile'
        ? ProfileForm.match(model.profile, {
            Loading: () =>
              h.p([h.Class('label py-6 text-center')], ['Loading…']),
            Failed: ({ reason }) =>
              h.p([h.Role('alert'), h.Class('text-signal')], [reason]),
            Editing: ({ name, tagline }) =>
              profileFormView(model, name, tagline, false, h),
            Saving: ({ name, tagline }) =>
              profileFormView(model, name, tagline, true, h),
          })
        : model.section === 'Fans'
          ? asyncView(model.fans, fans => fansView(fans, h), h)
          : h.submodel({
              slotId: 'agent-access',
              model: model.agentAccess,
              view: AgentAccess.view,
              toParentMessage: toGotAgentAccessMessage,
            }),
    ],
  ),
)

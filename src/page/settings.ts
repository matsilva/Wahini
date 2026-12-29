import { Array, Effect, Option, Schema } from 'effect'
import { AsyncData, Command, Submodel, Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import { describeFailure, uploadProfilePhoto, withApi } from '../api'
import { appVersion, changelogUrl } from '../appVersion'
import { linkIconView } from '../linkIcons'
import { resizePhoto } from '../photoResize'
import { streamRouter } from '../route'
import {
  LinkShare,
  ShareLinkOutcome,
  linkShareAfter,
  sharePublicPageLink,
} from '../shareLink'
import { ProfileDraft, fansCsvPath } from '../shared/api'
import {
  Fan,
  MAX_BIO_LENGTH,
  MAX_COUNT_IN_SECONDS,
  Profile,
  RecorderSettings,
} from '../shared/domain'
import {
  type LinkPlatform,
  MAX_LINKS,
  MAX_LINK_LABEL_LENGTH,
  linkPlatform,
  linkPlatformName,
  normalizeLinkUrl,
} from '../shared/links'
import { asyncView, formatDate } from '../ui'
import * as AgentAccess from './agentAccess'

// MODEL

const FansData = AsyncData.Schema(Schema.Array(Fan), Schema.String)

// One row of the links editor. `key` tells rows apart while they are added,
// removed and reordered.
export const LinkRow = Schema.Struct({
  key: Schema.Number,
  label: Schema.String,
  url: Schema.String,
})
export type LinkRow = typeof LinkRow.Type

export const ProfileDraftForm = Schema.Struct({
  name: Schema.String,
  tagline: Schema.String,
  bio: Schema.String,
  links: Schema.Array(LinkRow),
  nextLinkKey: Schema.Number,
})
export type ProfileDraftForm = typeof ProfileDraftForm.Type

export const ProfileForm = defineTaggedUnion({
  Loading: {},
  Editing: { draft: ProfileDraftForm },
  Saving: { draft: ProfileDraftForm },
  Failed: { reason: Schema.String },
})
export type ProfileForm = typeof ProfileForm.Type

// The band photo is saved the moment it is picked, apart from the form.
export const PhotoChange = defineTaggedUnion({
  Idle: {},
  Uploading: {},
  Removing: {},
  Failed: { reason: Schema.String },
})
export type PhotoChange = typeof PhotoChange.Type

export const RecorderForm = defineTaggedUnion({
  Loading: {},
  Editing: {
    countInSeconds: Schema.Number,
    maybeNotice: Schema.Option(Schema.String),
  },
  Saving: {
    countInSeconds: Schema.Number,
    previousCountInSeconds: Schema.Number,
  },
  Failed: { reason: Schema.String },
})
export type RecorderForm = typeof RecorderForm.Type

export const Section = Schema.Literals(['Profile', 'Capture', 'Fans', 'Agents'])
export type Section = typeof Section.Type

const sections: ReadonlyArray<Section> = [
  'Profile',
  'Capture',
  'Fans',
  'Agents',
]

export const Model = Schema.Struct({
  section: Section,
  savedProfile: Schema.Option(Profile),
  profile: ProfileForm,
  photo: PhotoChange,
  maybeSavedNotice: Schema.Option(Schema.String),
  recorder: RecorderForm,
  fans: FansData.schema,
  publicLink: LinkShare,
  agentAccess: AgentAccess.Model,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  SelectedSection: { section: Section },
  ChangedName: { value: Schema.String },
  ChangedTagline: { value: Schema.String },
  ChangedBio: { value: Schema.String },
  ClickedAddLink: {},
  ChangedLinkLabel: { key: Schema.Number, value: Schema.String },
  ChangedLinkUrl: { key: Schema.Number, value: Schema.String },
  ClickedMoveLinkUp: { key: Schema.Number },
  ClickedRemoveLink: { key: Schema.Number },
  SubmittedProfile: {},
  SucceededLoadProfile: { profile: Profile },
  FailedLoadProfile: { reason: Schema.String },
  SucceededSaveProfile: { profile: Profile },
  FailedSaveProfile: { reason: Schema.String },
  SelectedPhotoFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  SucceededUploadPhoto: { profile: Profile },
  FailedUploadPhoto: { reason: Schema.String },
  ClickedRemovePhoto: {},
  SucceededRemovePhoto: { profile: Profile },
  FailedRemovePhoto: { reason: Schema.String },
  SelectedCountIn: { seconds: Schema.Number },
  SucceededLoadRecorderSettings: { settings: RecorderSettings },
  FailedLoadRecorderSettings: { reason: Schema.String },
  SucceededSaveRecorderSettings: { settings: RecorderSettings },
  FailedSaveRecorderSettings: { reason: Schema.String },
  SucceededLoadFans: { fans: Schema.Array(Fan) },
  FailedLoadFans: { reason: Schema.String },
  ClickedSharePublicPage: {},
  CompletedSharePublicPage: { outcome: ShareLinkOutcome },
  FailedSharePublicPage: { reason: Schema.String },
  GotAgentAccessMessage: { message: AgentAccess.Message },
})
export type Message = typeof Message.Type

export const OutMessage = defineMessageUnion({
  SavedRecorderSettings: { settings: RecorderSettings },
})
export type OutMessage = typeof OutMessage.Type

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

export const SaveProfile = Command.define('SaveProfile', {
  args: { profile: ProfileDraft },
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

export const UploadPhoto = Command.define('UploadPhoto', {
  args: { file: Schema.instanceOf(File) },
  messages: [Message.SucceededUploadPhoto, Message.FailedUploadPhoto],
  execute: ({ file }) =>
    resizePhoto(file).pipe(
      Effect.flatMap(uploadProfilePhoto),
      Effect.map(profile => Message.SucceededUploadPhoto({ profile })),
      Effect.catch(error =>
        Effect.succeed(
          Message.FailedUploadPhoto({
            reason:
              error._tag === 'PhotoUnreadable'
                ? error.message
                : describeFailure(error),
          }),
        ),
      ),
    ),
})

export const RemovePhoto = Command.define('RemovePhoto', {
  messages: [Message.SucceededRemovePhoto, Message.FailedRemovePhoto],
  execute: withApi(client => client.studio.removeProfilePhoto()).pipe(
    Effect.map(profile => Message.SucceededRemovePhoto({ profile })),
    Effect.catch(error =>
      Effect.succeed(
        Message.FailedRemovePhoto({ reason: describeFailure(error) }),
      ),
    ),
  ),
})

const LoadRecorderSettings = Command.define('LoadRecorderSettings', {
  messages: [
    Message.SucceededLoadRecorderSettings,
    Message.FailedLoadRecorderSettings,
  ],
  execute: withApi(client => client.studio.recorderSettings()).pipe(
    Effect.map(settings => Message.SucceededLoadRecorderSettings({ settings })),
    Effect.catch(error =>
      Effect.succeed(
        Message.FailedLoadRecorderSettings({ reason: describeFailure(error) }),
      ),
    ),
  ),
})

export const SaveRecorderSettings = Command.define('SaveRecorderSettings', {
  args: { settings: RecorderSettings },
  messages: [
    Message.SucceededSaveRecorderSettings,
    Message.FailedSaveRecorderSettings,
  ],
  execute: ({ settings }) =>
    withApi(client =>
      client.studio.updateRecorderSettings({ payload: settings }),
    ).pipe(
      Effect.map(saved =>
        Message.SucceededSaveRecorderSettings({ settings: saved }),
      ),
      Effect.catch(error =>
        Effect.succeed(
          Message.FailedSaveRecorderSettings({
            reason: describeFailure(error),
          }),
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

export const SharePublicPage = Command.define('SharePublicPage', {
  args: { title: Schema.String },
  messages: [Message.CompletedSharePublicPage, Message.FailedSharePublicPage],
  execute: ({ title }) =>
    sharePublicPageLink(title).pipe(
      Effect.map(outcome => Message.CompletedSharePublicPage({ outcome })),
      Effect.catch(error =>
        Effect.succeed(
          Message.FailedSharePublicPage({ reason: error.message }),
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
      photo: PhotoChange.Idle(),
      maybeSavedNotice: Option.none(),
      recorder: RecorderForm.Loading(),
      fans: FansData.Loading(),
      publicLink: LinkShare.Idle(),
      agentAccess: agentAccessInit.model,
    },
    commands: [
      LoadProfile(),
      LoadRecorderSettings(),
      LoadFans(),
      ...Command.mapMessages(
        agentAccessInit.commands ?? [],
        toGotAgentAccessMessage,
      ),
    ],
  }
}

// UPDATE

export type UpdateReturn = Update.ReturnWithOutMessage<
  Model,
  Message,
  OutMessage
>

export const draftOf = (profile: Profile): ProfileDraftForm => ({
  name: profile.name,
  tagline: profile.tagline,
  bio: profile.bio,
  links: Array.map(profile.links, (link, key) => ({ key, ...link })),
  nextLinkKey: profile.links.length,
})

const editing = (
  model: Model,
  modify: (draft: ProfileDraftForm) => ProfileDraftForm,
): Model =>
  ProfileForm.match(model.profile, {
    Editing: ({ draft }) =>
      modifyFields(model, {
        profile: () => ProfileForm.Editing({ draft: modify(draft) }),
        maybeSavedNotice: () => Option.none(),
      }),
    Loading: () => model,
    Saving: () => model,
    Failed: () => model,
  })

const editingLink = (
  model: Model,
  key: number,
  modify: (row: LinkRow) => LinkRow,
): Model =>
  editing(model, draft =>
    modifyFields(draft, {
      links: links =>
        Array.map(links, row => (row.key === key ? modify(row) : row)),
    }),
  )

const movedUp = (
  links: ReadonlyArray<LinkRow>,
  key: number,
): ReadonlyArray<LinkRow> =>
  Option.match(
    Array.findFirstIndex(links, row => row.key === key),
    {
      onNone: () => links,
      onSome: index =>
        index === 0
          ? links
          : Array.flatten([
              links.slice(0, index - 1),
              links.slice(index, index + 1),
              links.slice(index - 1, index),
              links.slice(index + 1),
            ]),
    },
  )

const toProfileDraft = (draft: ProfileDraftForm): ProfileDraft => ({
  name: draft.name,
  tagline: draft.tagline,
  bio: draft.bio,
  links: Array.map(draft.links, ({ label, url }) => ({ label, url })),
})

// NOTE: A photo change answers with the whole saved profile, but the form
// keeps whatever the artist typed and has not saved yet.
const withSavedProfile = (model: Model, profile: Profile): Model =>
  modifyFields(model, {
    savedProfile: () => Option.some(profile),
    photo: () => PhotoChange.Idle(),
  })

const foldAgentAccess = Update.foldChild({
  update: AgentAccess.update,
  read: (model: Model) => Option.some(model.agentAccess),
  write: (model, nextAgentAccess) =>
    modifyFields(model, { agentAccess: () => nextAgentAccess }),
  toParentMessage: toGotAgentAccessMessage,
})

const publicPageTitle = (model: Model): string =>
  Option.match(model.savedProfile, {
    onNone: () => 'My public page',
    onSome: ({ name }) => (name === '' ? 'My public page' : name),
  })

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    SelectedSection: ({ section }) => ({
      model: modifyFields(model, { section: () => section }),
    }),
    ChangedName: ({ value }) => ({
      model: editing(model, draft => ({ ...draft, name: value })),
    }),
    ChangedTagline: ({ value }) => ({
      model: editing(model, draft => ({ ...draft, tagline: value })),
    }),
    ChangedBio: ({ value }) => ({
      model: editing(model, draft => ({ ...draft, bio: value })),
    }),
    ClickedAddLink: () => ({
      model: editing(model, draft =>
        draft.links.length >= MAX_LINKS
          ? draft
          : modifyFields(draft, {
              links: links => [
                ...links,
                { key: draft.nextLinkKey, label: '', url: '' },
              ],
              nextLinkKey: key => key + 1,
            }),
      ),
    }),
    ChangedLinkLabel: ({ key, value }) => ({
      model: editingLink(model, key, row => ({ ...row, label: value })),
    }),
    ChangedLinkUrl: ({ key, value }) => ({
      model: editingLink(model, key, row => ({ ...row, url: value })),
    }),
    ClickedMoveLinkUp: ({ key }) => ({
      model: editing(model, draft =>
        modifyFields(draft, { links: links => movedUp(links, key) }),
      ),
    }),
    ClickedRemoveLink: ({ key }) => ({
      model: editing(model, draft =>
        modifyFields(draft, {
          links: links => Array.filter(links, row => row.key !== key),
        }),
      ),
    }),
    SubmittedProfile: () =>
      ProfileForm.match<UpdateReturn>(model.profile, {
        Editing: ({ draft }) => ({
          model: modifyFields(model, {
            profile: () => ProfileForm.Saving({ draft }),
          }),
          commands: [SaveProfile({ profile: toProfileDraft(draft) })],
        }),
        Saving: () => ({ model }),
        Loading: () => ({ model }),
        Failed: () => ({ model }),
      }),
    SucceededLoadProfile: ({ profile }) => ({
      model: modifyFields(model, {
        savedProfile: () => Option.some(profile),
        profile: () => ProfileForm.Editing({ draft: draftOf(profile) }),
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
        profile: () => ProfileForm.Editing({ draft: draftOf(profile) }),
        maybeSavedNotice: () => Option.some('Saved · public page updated'),
      }),
    }),
    FailedSaveProfile: ({ reason }) =>
      ProfileForm.match<UpdateReturn>(model.profile, {
        Saving: ({ draft }) => ({
          model: modifyFields(model, {
            profile: () => ProfileForm.Editing({ draft }),
            maybeSavedNotice: () => Option.some(reason),
          }),
        }),
        Editing: () => ({ model }),
        Loading: () => ({ model }),
        Failed: () => ({ model }),
      }),
    SelectedPhotoFiles: ({ files }) =>
      Option.match(Array.head(files), {
        onNone: () => ({ model }),
        onSome: file =>
          model.photo._tag === 'Uploading' || model.photo._tag === 'Removing'
            ? { model }
            : {
                model: modifyFields(model, {
                  photo: () => PhotoChange.Uploading(),
                }),
                commands: [UploadPhoto({ file })],
              },
      }),
    SucceededUploadPhoto: ({ profile }) => ({
      model: withSavedProfile(model, profile),
    }),
    FailedUploadPhoto: ({ reason }) => ({
      model: modifyFields(model, {
        photo: () => PhotoChange.Failed({ reason }),
      }),
    }),
    ClickedRemovePhoto: () =>
      model.photo._tag === 'Uploading' || model.photo._tag === 'Removing'
        ? { model }
        : {
            model: modifyFields(model, {
              photo: () => PhotoChange.Removing(),
            }),
            commands: [RemovePhoto()],
          },
    SucceededRemovePhoto: ({ profile }) => ({
      model: withSavedProfile(model, profile),
    }),
    FailedRemovePhoto: ({ reason }) => ({
      model: modifyFields(model, {
        photo: () => PhotoChange.Failed({ reason }),
      }),
    }),
    SelectedCountIn: ({ seconds }) =>
      RecorderForm.match<UpdateReturn>(model.recorder, {
        Editing: ({ countInSeconds }) => {
          const nextSeconds = Math.min(
            MAX_COUNT_IN_SECONDS,
            Math.max(0, Math.round(seconds)),
          )
          return nextSeconds === countInSeconds
            ? { model }
            : {
                model: modifyFields(model, {
                  recorder: () =>
                    RecorderForm.Saving({
                      countInSeconds: nextSeconds,
                      previousCountInSeconds: countInSeconds,
                    }),
                }),
                commands: [
                  SaveRecorderSettings({
                    settings: { countInSeconds: nextSeconds },
                  }),
                ],
              }
        },
        Saving: () => ({ model }),
        Loading: () => ({ model }),
        Failed: () => ({ model }),
      }),
    SucceededLoadRecorderSettings: ({ settings }) => ({
      model: modifyFields(model, {
        recorder: () =>
          RecorderForm.Editing({
            countInSeconds: settings.countInSeconds,
            maybeNotice: Option.none(),
          }),
      }),
    }),
    FailedLoadRecorderSettings: ({ reason }) => ({
      model: modifyFields(model, {
        recorder: () => RecorderForm.Failed({ reason }),
      }),
    }),
    SucceededSaveRecorderSettings: ({ settings }) => ({
      model: modifyFields(model, {
        recorder: () =>
          RecorderForm.Editing({
            countInSeconds: settings.countInSeconds,
            maybeNotice: Option.some('Saved'),
          }),
      }),
      outMessage: OutMessage.SavedRecorderSettings({ settings }),
    }),
    FailedSaveRecorderSettings: ({ reason }) =>
      RecorderForm.match<UpdateReturn>(model.recorder, {
        Saving: ({ previousCountInSeconds }) => ({
          model: modifyFields(model, {
            recorder: () =>
              RecorderForm.Editing({
                countInSeconds: previousCountInSeconds,
                maybeNotice: Option.some(reason),
              }),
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
    ClickedSharePublicPage: () =>
      model.publicLink._tag === 'Sharing'
        ? { model }
        : {
            model: modifyFields(model, {
              publicLink: () => LinkShare.Sharing(),
            }),
            commands: [SharePublicPage({ title: publicPageTitle(model) })],
          },
    CompletedSharePublicPage: ({ outcome }) => ({
      model: modifyFields(model, {
        publicLink: () => linkShareAfter(outcome),
      }),
    }),
    FailedSharePublicPage: ({ reason }) => ({
      model: modifyFields(model, {
        publicLink: () => LinkShare.Failed({ reason }),
      }),
    }),
    GotAgentAccessMessage: ({ message: agentAccessMessage }) =>
      foldAgentAccess(model, agentAccessMessage),
  })

// VIEW
// Device face (see AGENTS.md "Layout rules"): the display shows who you are
// on your public page and the counts that matter; one section shows at a
// time below it, so nothing important ends up a long scroll away.

const isDraftDirty = (
  maybeSaved: Option.Option<Profile>,
  draft: ProfileDraftForm,
): boolean =>
  Option.match(maybeSaved, {
    onNone: () => true,
    onSome: saved =>
      saved.name !== draft.name ||
      saved.tagline !== draft.tagline ||
      saved.bio !== draft.bio ||
      saved.links.length !== draft.links.length ||
      Array.some(
        Array.zip(saved.links, draft.links),
        ([savedLink, row]) =>
          savedLink.label !== row.label || savedLink.url !== row.url,
      ),
  })

const fieldView = (
  id: string,
  label: string,
  control: Html,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [h.Class('flex flex-col gap-1.5')],
    [h.label([h.Class('label'), h.For(id)], [label]), control],
  )

const linkRowView = (
  row: LinkRow,
  index: number,
  h: HtmlBuilder<Message>,
): Html => {
  const shownPlatform = Option.match(normalizeLinkUrl(row.url), {
    onNone: (): LinkPlatform => 'Website',
    onSome: linkPlatform,
  })
  const number = index + 1
  return h.keyed('li')(
    `${row.key}`,
    [h.Class('flex flex-col gap-1.5 py-2')],
    [
      h.div(
        [h.Class('flex items-center gap-2')],
        [
          h.span(
            [
              h.Class(
                'flex size-9 shrink-0 items-center justify-center rounded-md bg-ink text-lcd-ink',
              ),
              h.Title(linkPlatformName(shownPlatform)),
            ],
            [linkIconView(shownPlatform, 'size-4', h)],
          ),
          h.input([
            h.Class('field min-w-0 flex-1'),
            h.Type('text'),
            h.InputMode('url'),
            h.AriaLabel(`Link ${number} address`),
            h.Placeholder('instagram.com/yourband or booking@…'),
            h.Value(row.url),
            h.Autocomplete('off'),
            h.Attribute('autocapitalize', 'off'),
            h.Spellcheck(false),
            h.OnInput(value => Message.ChangedLinkUrl({ key: row.key, value })),
          ]),
          h.button(
            [
              h.Type('button'),
              h.Class('key size-9 shrink-0 px-0'),
              h.AriaLabel(`Move link ${number} up`),
              h.Disabled(index === 0),
              h.OnClick(Message.ClickedMoveLinkUp({ key: row.key })),
            ],
            ['↑'],
          ),
          h.button(
            [
              h.Type('button'),
              h.Class('key size-9 shrink-0 px-0'),
              h.AriaLabel(`Remove link ${number}`),
              h.OnClick(Message.ClickedRemoveLink({ key: row.key })),
            ],
            ['✕'],
          ),
        ],
      ),
      h.div(
        [h.Class('pl-11')],
        [
          h.input([
            h.Class('field w-full py-1.5 text-sm'),
            h.Type('text'),
            h.AriaLabel(`Link ${number} label`),
            h.Placeholder(
              `Label (optional) · ${linkPlatformName(shownPlatform)}`,
            ),
            h.Value(row.label),
            h.Maxlength(MAX_LINK_LABEL_LENGTH),
            h.Autocomplete('off'),
            h.OnInput(value =>
              Message.ChangedLinkLabel({ key: row.key, value }),
            ),
          ]),
        ],
      ),
    ],
  )
}

const linksEditorView = (
  links: ReadonlyArray<LinkRow>,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [h.Class('flex flex-col gap-1.5')],
    [
      h.div(
        [h.Class('flex items-baseline justify-between gap-3')],
        [
          h.span([h.Class('label'), h.Id('links-label')], ['Links']),
          h.span([h.Class('label')], [`${links.length} / ${MAX_LINKS}`]),
        ],
      ),
      h.p(
        [h.Class('text-xs text-ink-soft')],
        [
          'Instagram, Spotify, Bandcamp, a booking email… Each shows as an icon under your name on the public page.',
        ],
      ),
      Array.isReadonlyArrayEmpty(links)
        ? h.empty
        : h.ol(
            [
              h.Class('divide-y divide-alu-dark'),
              h.AriaLabelledBy('links-label'),
            ],
            Array.map(links, (row, index) => linkRowView(row, index, h)),
          ),
      links.length >= MAX_LINKS
        ? h.empty
        : h.button(
            [
              h.Type('button'),
              h.Class('key self-start text-sm'),
              h.OnClick(Message.ClickedAddLink()),
            ],
            ['+ Add link'],
          ),
    ],
  )

const profileFormView = (
  model: Model,
  draft: ProfileDraftForm,
  isSaving: boolean,
  h: HtmlBuilder<Message>,
): Html => {
  const isDirty = isDraftDirty(model.savedProfile, draft)
  return h.form(
    [
      h.Class('panel flex flex-col gap-4 p-4'),
      h.OnSubmit(Message.SubmittedProfile()),
    ],
    [
      fieldView(
        'profile-name',
        'Artist or band name',
        h.input([
          h.Id('profile-name'),
          h.Class('field text-lg'),
          h.Value(draft.name),
          h.Autocomplete('off'),
          h.OnInput(value => Message.ChangedName({ value })),
        ]),
        h,
      ),
      fieldView(
        'profile-tagline',
        'Tagline',
        h.input([
          h.Id('profile-tagline'),
          h.Class('field'),
          h.Placeholder('One line about the music'),
          h.Value(draft.tagline),
          h.Autocomplete('off'),
          h.OnInput(value => Message.ChangedTagline({ value })),
        ]),
        h,
      ),
      h.div(
        [h.Class('flex flex-col gap-1.5')],
        [
          h.div(
            [h.Class('flex items-baseline justify-between gap-3')],
            [
              h.label([h.Class('label'), h.For('profile-bio')], ['Bio']),
              h.span(
                [
                  h.Class(
                    `label ${draft.bio.trim().length > MAX_BIO_LENGTH ? 'text-signal' : ''}`,
                  ),
                ],
                [`${draft.bio.trim().length} / ${MAX_BIO_LENGTH}`],
              ),
            ],
          ),
          h.textarea([
            h.Id('profile-bio'),
            h.Class('field min-h-28 text-sm leading-relaxed'),
            h.Rows(4),
            h.Placeholder(
              'A few sentences: who you are, where you play, what it sounds like. Shown under the music.',
            ),
            h.Value(draft.bio),
            h.OnInput(value => Message.ChangedBio({ value })),
          ]),
        ],
      ),
      linksEditorView(draft.links, h),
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
              h.span(
                [
                  h.Class('label normal-case tracking-normal'),
                  h.AriaLive('polite'),
                ],
                [notice],
              ),
          }),
        ],
      ),
    ],
  )
}

// The band photo: saved as soon as it is picked, apart from the form.
const photoPanelView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const maybePhotoUrl = Option.flatMap(
    model.savedProfile,
    profile => profile.maybePhotoUrl,
  )
  const isBusy =
    model.photo._tag === 'Uploading' || model.photo._tag === 'Removing'
  return h.section(
    [h.Class('panel flex items-center gap-4 p-4'), h.AriaLabel('Band photo')],
    [
      h.div(
        [
          h.Class(
            'lcd flex size-24 shrink-0 items-center justify-center overflow-hidden p-0',
          ),
        ],
        [
          Option.match(maybePhotoUrl, {
            onNone: () =>
              h.span(
                [
                  h.Class(
                    'font-mono text-[10px] uppercase tracking-[0.15em] text-lcd-dim',
                  ),
                ],
                ['No photo'],
              ),
            onSome: photoUrl =>
              h.img([
                h.Src(photoUrl),
                h.Alt('Your band photo'),
                h.Class('size-full object-cover'),
              ]),
          }),
        ],
      ),
      h.div(
        [h.Class('flex min-w-0 flex-1 flex-col gap-2')],
        [
          h.span([h.Class('label')], ['Band photo']),
          h.div(
            [h.Class('flex flex-wrap gap-2')],
            [
              h.label(
                [
                  h.Class(
                    `key text-sm ${isBusy ? 'pointer-events-none opacity-50' : 'cursor-pointer'}`,
                  ),
                ],
                [
                  Option.isSome(maybePhotoUrl) ? 'Change…' : 'Choose photo…',
                  h.input([
                    h.Type('file'),
                    h.Accept('image/*'),
                    h.Class('sr-only'),
                    h.Disabled(isBusy),
                    h.OnFileChange(files =>
                      Message.SelectedPhotoFiles({ files }),
                    ),
                  ]),
                ],
              ),
              Option.isSome(maybePhotoUrl)
                ? h.button(
                    [
                      h.Type('button'),
                      h.Class('key text-sm'),
                      h.Disabled(isBusy),
                      h.OnClick(Message.ClickedRemovePhoto()),
                    ],
                    ['Remove'],
                  )
                : h.empty,
            ],
          ),
          h.p(
            [
              h.Role(model.photo._tag === 'Failed' ? 'alert' : 'status'),
              h.Class(
                `text-xs ${model.photo._tag === 'Failed' ? 'text-signal' : 'text-ink-soft'}`,
              ),
            ],
            [
              PhotoChange.match(model.photo, {
                Idle: () =>
                  'Shown on your public page and when someone shares it.',
                Uploading: () => 'Uploading…',
                Removing: () => 'Removing…',
                Failed: ({ reason }) => reason,
              }),
            ],
          ),
        ],
      ),
    ],
  )
}

const profileView = (model: Model, h: HtmlBuilder<Message>): Html =>
  ProfileForm.match(model.profile, {
    Loading: () => h.p([h.Class('label py-6 text-center')], ['Loading…']),
    Failed: ({ reason }) =>
      h.p([h.Role('alert'), h.Class('text-signal')], [reason]),
    Editing: ({ draft }) =>
      h.div(
        [h.Class('flex flex-col gap-3')],
        [photoPanelView(model, h), profileFormView(model, draft, false, h)],
      ),
    Saving: ({ draft }) =>
      h.div(
        [h.Class('flex flex-col gap-3')],
        [photoPanelView(model, h), profileFormView(model, draft, true, h)],
      ),
  })

const countInLabel = (seconds: number): string =>
  seconds === 0 ? 'Off' : `${seconds} s`

const stepKey = (
  label: string,
  glyph: string,
  seconds: number,
  isDisabled: boolean,
  h: HtmlBuilder<Message>,
): Html =>
  h.button(
    [
      h.Type('button'),
      h.Class('key size-12 shrink-0 px-0 text-lg'),
      h.AriaLabel(label),
      h.Disabled(isDisabled),
      h.OnClick(Message.SelectedCountIn({ seconds })),
    ],
    [glyph],
  )

const recorderFormView = (
  countInSeconds: number,
  maybeNotice: Option.Option<string>,
  isSaving: boolean,
  h: HtmlBuilder<Message>,
): Html =>
  h.section(
    [h.Class('panel flex flex-col gap-3 p-4')],
    [
      h.div(
        [h.Class('flex flex-col gap-1')],
        [
          h.h2([h.Class('label'), h.Id('count-in-label')], ['Count-in']),
          h.p(
            [h.Class('text-sm text-ink-soft')],
            [
              'A silent countdown on the display after you tap record, so you can get your hands on the instrument. Used by the recorder and the Lyrics tab.',
            ],
          ),
        ],
      ),
      h.div(
        [
          h.Class('flex items-center gap-2'),
          h.Role('group'),
          h.AriaLabelledBy('count-in-label'),
        ],
        [
          stepKey(
            'Shorter count-in',
            '−',
            countInSeconds - 1,
            isSaving || countInSeconds <= 0,
            h,
          ),
          h.output(
            [
              h.Class(
                'lcd flex h-12 min-w-0 flex-1 items-center justify-center font-mono text-xl tabular-nums text-lcd-ink',
              ),
              h.AriaLive('polite'),
            ],
            [countInLabel(countInSeconds)],
          ),
          stepKey(
            'Longer count-in',
            '+',
            countInSeconds + 1,
            isSaving || countInSeconds >= MAX_COUNT_IN_SECONDS,
            h,
          ),
        ],
      ),
      h.p(
        [h.Class('label'), h.AriaLive('polite')],
        [
          isSaving
            ? 'Saving…'
            : Option.getOrElse(
                maybeNotice,
                () => `0 to ${MAX_COUNT_IN_SECONDS} seconds · 0 is off`,
              ),
        ],
      ),
    ],
  )

const recorderView = (model: Model, h: HtmlBuilder<Message>): Html =>
  RecorderForm.match(model.recorder, {
    Loading: () => h.p([h.Class('label py-6 text-center')], ['Loading…']),
    Failed: ({ reason }) =>
      h.p([h.Role('alert'), h.Class('text-signal')], [reason]),
    Editing: ({ countInSeconds, maybeNotice }) =>
      recorderFormView(countInSeconds, maybeNotice, false, h),
    Saving: ({ countInSeconds }) =>
      recorderFormView(countInSeconds, Option.none(), true, h),
  })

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

const sharePublicPageView = (
  publicLink: LinkShare,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [h.Class('flex flex-col items-center gap-2')],
    [
      h.button(
        [
          h.Type('button'),
          h.Class('key'),
          h.Disabled(publicLink._tag === 'Sharing'),
          h.OnClick(Message.ClickedSharePublicPage()),
        ],
        [
          LinkShare.match(publicLink, {
            Idle: () => 'Share your public page →',
            Sharing: () => 'Sharing…',
            Copied: () => 'Link copied ✓',
            Failed: () => 'Share your public page →',
          }),
        ],
      ),
      h.p(
        [h.Role('status'), h.Class('text-center text-xs text-ink-soft')],
        [
          LinkShare.match(publicLink, {
            Idle: () => '',
            Sharing: () => '',
            Copied: () => 'Paste it anywhere to send fans your way.',
            Failed: ({ reason }) => reason,
          }),
        ],
      ),
    ],
  )

const fansView = (
  fans: ReadonlyArray<Fan>,
  publicLink: LinkShare,
  h: HtmlBuilder<Message>,
): Html =>
  Array.match(fans, {
    onEmpty: () =>
      h.div(
        [h.Class('panel flex flex-col items-center gap-3 px-4 py-12')],
        [
          h.p([h.Class('label')], ['No fans yet']),
          sharePublicPageView(publicLink, h),
        ],
      ),
    onNonEmpty: nonEmptyFans =>
      h.section(
        [h.Class('panel px-4 py-1')],
        [
          h.div(
            [
              h.Class(
                'flex items-center justify-between gap-3 border-b border-alu-dark py-2',
              ),
            ],
            [
              h.span(
                [h.Class('label')],
                [
                  `${nonEmptyFans.length} ${nonEmptyFans.length === 1 ? 'fan' : 'fans'}`,
                ],
              ),
              h.a(
                [
                  h.Href(fansCsvPath),
                  h.Download(''),
                  h.Class('key h-9 text-sm'),
                  h.Title(
                    'Download every fan as a spreadsheet file for Mailchimp, Buttondown or any mailing tool',
                  ),
                ],
                ['↓ CSV'],
              ),
            ],
          ),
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
    Editing: ({ draft }) => Option.some(draft),
    Saving: ({ draft }) => Option.some(draft),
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
    Capture: '',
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
      h.Class('grid grid-cols-4 gap-1 rounded-xl border border-alu-dark p-1'),
      h.Role('tablist'),
    ],
    Array.map(sections, section =>
      h.button(
        [
          h.Type('button'),
          h.Role('tab'),
          h.AriaSelected(model.section === section),
          h.Class(
            `flex items-center justify-center gap-1.5 rounded-lg py-2 font-mono text-[11px] uppercase tracking-[0.15em] ${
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
        ? profileView(model, h)
        : model.section === 'Capture'
          ? recorderView(model, h)
          : model.section === 'Fans'
            ? asyncView(
                model.fans,
                fans => fansView(fans, model.publicLink, h),
                h,
              )
            : h.submodel({
                slotId: 'agent-access',
                model: model.agentAccess,
                view: AgentAccess.view,
                toParentMessage: toGotAgentAccessMessage,
              }),
    ],
  ),
)

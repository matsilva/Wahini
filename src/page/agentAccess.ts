import { Array, Effect, Option, Redacted, Schema, String } from 'effect'
import { AsyncData, Command, Submodel, Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import * as Tabs from '@foldkit/ui/tabs'

import { describeFailure, withApi } from '../api'
import { llmsTxtPath, mcpPath, openApiPath } from '../shared/api'
import { AgentKey, AgentKeyId } from '../shared/domain'
import { asyncView, formatDate } from '../ui'

// MODEL

const KeysData = AsyncData.Schema(Schema.Array(AgentKey), Schema.String)

const Secret = Schema.Redacted(Schema.String)

export const AgentClient = Schema.Literals([
  'ClaudeCode',
  'ClaudeDesktop',
  'Cursor',
  'Grok',
  'ChatGpt',
  'Other',
])
export type AgentClient = typeof AgentClient.Type

const agentClients: ReadonlyArray<AgentClient> = AgentClient.literals

export const CopyTarget = Schema.Literals([
  'Secret',
  'ClaudeCodeCommand',
  'ClaudeDesktopConfig',
  'CursorConfig',
  'GrokRequest',
  'OpenAiRequest',
  'McpUrl',
  'AuthHeader',
  'OpenApiUrl',
  'LlmsTxtUrl',
])
export type CopyTarget = typeof CopyTarget.Type

export const CreateForm = defineTaggedUnion({
  Idle: {},
  Creating: {},
  Failed: { reason: Schema.String },
})
export type CreateForm = typeof CreateForm.Type

export const NewKey = defineTaggedUnion({
  Hidden: {},
  Showing: { name: Schema.String, secret: Secret },
})
export type NewKey = typeof NewKey.Type

export const Revoke = defineTaggedUnion({
  Idle: {},
  Confirming: { agentKeyId: AgentKeyId },
  Revoking: { agentKeyId: AgentKeyId },
  Failed: { agentKeyId: AgentKeyId, reason: Schema.String },
})
export type Revoke = typeof Revoke.Type

export const CopyFeedback = defineTaggedUnion({
  Idle: {},
  Copied: { target: CopyTarget },
  Failed: { target: CopyTarget },
})
export type CopyFeedback = typeof CopyFeedback.Type

export const Model = Schema.Struct({
  keys: KeysData.schema,
  maybeOrigin: Schema.Option(Schema.String),
  draftName: Schema.String,
  create: CreateForm,
  newKey: NewKey,
  revoke: Revoke,
  copy: CopyFeedback,
  client: AgentClient,
  clientTabs: Tabs.Model,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  CompletedReadOrigin: { origin: Schema.String },
  SucceededLoadAgentKeys: { keys: Schema.Array(AgentKey) },
  FailedLoadAgentKeys: { reason: Schema.String },
  ChangedKeyName: { value: Schema.String },
  SubmittedNewKey: {},
  SucceededCreateAgentKey: { key: AgentKey, secret: Secret },
  FailedCreateAgentKey: { reason: Schema.String },
  ClickedDone: {},
  ClickedRevoke: { agentKeyId: AgentKeyId },
  ClickedKeepKey: {},
  ClickedConfirmRevoke: { agentKeyId: AgentKeyId },
  SucceededRevokeAgentKey: { agentKeyId: AgentKeyId },
  FailedRevokeAgentKey: { agentKeyId: AgentKeyId, reason: Schema.String },
  ClickedCopy: { target: CopyTarget },
  SucceededCopyText: { target: CopyTarget },
  FailedCopyText: { target: CopyTarget },
  GotClientTabsMessage: { message: Tabs.Message },
})
export type Message = typeof Message.Type

// COMMAND

export const ReadOrigin = Command.define('ReadOrigin', {
  messages: [Message.CompletedReadOrigin],
  execute: Effect.sync(() =>
    Message.CompletedReadOrigin({ origin: window.location.origin }),
  ),
})

export const LoadAgentKeys = Command.define('LoadAgentKeys', {
  messages: [Message.SucceededLoadAgentKeys, Message.FailedLoadAgentKeys],
  execute: withApi(client => client.agentKeys.list()).pipe(
    Effect.map(keys => Message.SucceededLoadAgentKeys({ keys })),
    Effect.catch(error =>
      Effect.succeed(
        Message.FailedLoadAgentKeys({ reason: describeFailure(error) }),
      ),
    ),
  ),
})

export const CreateAgentKey = Command.define('CreateAgentKey', {
  args: { name: Schema.String },
  messages: [Message.SucceededCreateAgentKey, Message.FailedCreateAgentKey],
  execute: ({ name }) =>
    withApi(client => client.agentKeys.create({ payload: { name } })).pipe(
      Effect.map(created =>
        Message.SucceededCreateAgentKey({
          key: created.key,
          secret: Redacted.make(created.secret),
        }),
      ),
      Effect.catch(error =>
        Effect.succeed(
          Message.FailedCreateAgentKey({ reason: describeFailure(error) }),
        ),
      ),
    ),
})

export const RevokeAgentKey = Command.define('RevokeAgentKey', {
  args: { agentKeyId: AgentKeyId },
  messages: [Message.SucceededRevokeAgentKey, Message.FailedRevokeAgentKey],
  execute: ({ agentKeyId }) =>
    withApi(client => client.agentKeys.revoke({ params: { agentKeyId } })).pipe(
      Effect.as(Message.SucceededRevokeAgentKey({ agentKeyId })),
      Effect.catch(error =>
        Effect.succeed(
          Message.FailedRevokeAgentKey({
            agentKeyId,
            reason: describeFailure(error),
          }),
        ),
      ),
    ),
})

export const CopyText = Command.define('CopyText', {
  args: { target: CopyTarget, text: Secret },
  messages: [Message.SucceededCopyText, Message.FailedCopyText],
  execute: ({ target, text }) =>
    Effect.tryPromise(() =>
      navigator.clipboard.writeText(Redacted.value(text)),
    ).pipe(
      Effect.as(Message.SucceededCopyText({ target })),
      Effect.catch(() => Effect.succeed(Message.FailedCopyText({ target }))),
    ),
})

// INIT

const clientTabsId = 'agent-clients'

export const initModel = (): Model => ({
  keys: KeysData.Loading(),
  maybeOrigin: Option.none(),
  draftName: '',
  create: CreateForm.Idle(),
  newKey: NewKey.Hidden(),
  revoke: Revoke.Idle(),
  copy: CopyFeedback.Idle(),
  client: 'ClaudeCode',
  clientTabs: Tabs.init({ id: clientTabsId }),
})

export const init = (): Update.Return<Model, Message> => ({
  model: initModel(),
  commands: [ReadOrigin(), LoadAgentKeys()],
})

// CONNECTION SNIPPETS

const keyPlaceholder = '<your key>'
const serverName = 'audetic-takes'
const serverLabel = 'audetic_takes'

type Endpoints = Readonly<{
  mcpUrl: string
  openApiUrl: string
  llmsTxtUrl: string
}>

const endpointsFor = (origin: string): Endpoints => ({
  mcpUrl: `${origin}${mcpPath}`,
  openApiUrl: `${origin}${openApiPath}`,
  llmsTxtUrl: `${origin}${llmsTxtPath}`,
})

const keyTextOf = (model: Model): string =>
  NewKey.match(model.newKey, {
    Hidden: () => keyPlaceholder,
    Showing: ({ secret }) => Redacted.value(secret),
  })

const snippetText = (
  target: CopyTarget,
  endpoints: Endpoints,
  keyText: string,
): string => {
  const { mcpUrl, openApiUrl, llmsTxtUrl } = endpoints
  const texts: Record<CopyTarget, string> = {
    Secret: keyText,
    ClaudeCodeCommand: `claude mcp add --transport http ${serverName} ${mcpUrl} \\
  --header "Authorization: Bearer ${keyText}"`,
    ClaudeDesktopConfig: `{
  "mcpServers": {
    "${serverName}": {
      "command": "npx",
      "args": [
        "mcp-remote",
        "${mcpUrl}",
        "--header",
        "Authorization:\${AUTH_HEADER}"
      ],
      "env": {
        "AUTH_HEADER": "Bearer ${keyText}"
      }
    }
  }
}`,
    CursorConfig: `{
  "mcpServers": {
    "${serverName}": {
      "url": "${mcpUrl}",
      "headers": {
        "Authorization": "Bearer ${keyText}"
      }
    }
  }
}`,
    GrokRequest: `curl https://api.x.ai/v1/responses \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer $XAI_API_KEY" \\
  -d '{
  "model": "grok-4.7",
  "input": "List my songs",
  "tools": [{
    "type": "mcp",
    "server_label": "${serverLabel}",
    "server_url": "${mcpUrl}",
    "headers": { "Authorization": "Bearer ${keyText}" }
  }]
}'`,
    OpenAiRequest: `curl https://api.openai.com/v1/responses \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer $OPENAI_API_KEY" \\
  -d '{
  "model": "gpt-6.2-astra",
  "input": "List my songs",
  "tools": [{
    "type": "mcp",
    "server_label": "${serverLabel}",
    "server_url": "${mcpUrl}",
    "authorization": "${keyText}",
    "require_approval": "never"
  }]
}'`,
    McpUrl: mcpUrl,
    AuthHeader: `Authorization: Bearer ${keyText}`,
    OpenApiUrl: openApiUrl,
    LlmsTxtUrl: llmsTxtUrl,
  }
  return texts[target]
}

// UPDATE

export type UpdateReturn = Update.Return<Model, Message>

const ClientTabs = Tabs.create<AgentClient>()

const foldClientTabsOutMessage = Tabs.OutMessage.match({
  Selected:
    ({ value }) =>
    (model: Model): UpdateReturn => ({
      model: modifyFields(model, {
        client: () =>
          Option.getOrElse(
            Array.findFirst(agentClients, client => client === value),
            () => model.client,
          ),
        copy: () => CopyFeedback.Idle(),
      }),
    }),
})

const foldClientTabs = Update.foldChild({
  update: ClientTabs.update,
  read: (model: Model) => Option.some(model.clientTabs),
  write: (model, nextClientTabs) =>
    modifyFields(model, { clientTabs: () => nextClientTabs }),
  toParentMessage: message => Message.GotClientTabsMessage({ message }),
  foldOutMessage: foldClientTabsOutMessage,
})

const revokingIdOf = (revoke: Revoke): Option.Option<AgentKeyId> =>
  Revoke.match(revoke, {
    Idle: () => Option.none(),
    Confirming: () => Option.none(),
    Revoking: ({ agentKeyId }) => Option.some(agentKeyId),
    Failed: () => Option.none(),
  })

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    CompletedReadOrigin: ({ origin }) => ({
      model: modifyFields(model, { maybeOrigin: () => Option.some(origin) }),
    }),
    SucceededLoadAgentKeys: ({ keys }) => ({
      model: modifyFields(model, {
        keys: () => KeysData.Success({ data: keys }),
      }),
    }),
    FailedLoadAgentKeys: ({ reason }) => ({
      model: modifyFields(model, {
        keys: () => KeysData.Failure({ error: reason }),
      }),
    }),
    ChangedKeyName: ({ value }) => ({
      model: modifyFields(model, {
        draftName: () => value,
        create: () =>
          model.create._tag === 'Creating' ? model.create : CreateForm.Idle(),
      }),
    }),
    SubmittedNewKey: () => {
      const name = String.trim(model.draftName)
      if (model.create._tag === 'Creating') {
        return { model }
      }
      if (String.isEmpty(name)) {
        return {
          model: modifyFields(model, {
            create: () =>
              CreateForm.Failed({ reason: 'Give the key a name first.' }),
          }),
        }
      }
      return {
        model: modifyFields(model, { create: () => CreateForm.Creating() }),
        commands: [CreateAgentKey({ name })],
      }
    },
    SucceededCreateAgentKey: ({ key, secret }) => ({
      model: modifyFields(model, {
        keys: () => AsyncData.map(model.keys, keys => [key, ...keys]),
        draftName: () => '',
        create: () => CreateForm.Idle(),
        newKey: () => NewKey.Showing({ name: key.name, secret }),
        copy: () => CopyFeedback.Idle(),
      }),
    }),
    FailedCreateAgentKey: ({ reason }) => ({
      model: modifyFields(model, {
        create: () => CreateForm.Failed({ reason }),
      }),
    }),
    ClickedDone: () => ({
      model: modifyFields(model, {
        newKey: () => NewKey.Hidden(),
        copy: () => CopyFeedback.Idle(),
      }),
    }),
    ClickedRevoke: ({ agentKeyId }) =>
      Option.isSome(revokingIdOf(model.revoke))
        ? { model }
        : {
            model: modifyFields(model, {
              revoke: () => Revoke.Confirming({ agentKeyId }),
            }),
          },
    ClickedKeepKey: () => ({
      model: modifyFields(model, { revoke: () => Revoke.Idle() }),
    }),
    ClickedConfirmRevoke: ({ agentKeyId }) =>
      model.revoke._tag === 'Confirming' &&
      model.revoke.agentKeyId === agentKeyId
        ? {
            model: modifyFields(model, {
              revoke: () => Revoke.Revoking({ agentKeyId }),
            }),
            commands: [RevokeAgentKey({ agentKeyId })],
          }
        : { model },
    SucceededRevokeAgentKey: ({ agentKeyId }) => ({
      model: modifyFields(model, {
        keys: () =>
          AsyncData.map(model.keys, keys =>
            Array.filter(keys, key => key.id !== agentKeyId),
          ),
        revoke: () => Revoke.Idle(),
      }),
    }),
    FailedRevokeAgentKey: ({ agentKeyId, reason }) => ({
      model: modifyFields(model, {
        revoke: () => Revoke.Failed({ agentKeyId, reason }),
      }),
    }),
    ClickedCopy: ({ target }) =>
      Option.match(model.maybeOrigin, {
        onNone: () => ({ model }),
        onSome: origin => ({
          model,
          commands: [
            CopyText({
              target,
              text: Redacted.make(
                snippetText(target, endpointsFor(origin), keyTextOf(model)),
              ),
            }),
          ],
        }),
      }),
    SucceededCopyText: ({ target }) => ({
      model: modifyFields(model, {
        copy: () => CopyFeedback.Copied({ target }),
      }),
    }),
    FailedCopyText: ({ target }) => ({
      model: modifyFields(model, {
        copy: () => CopyFeedback.Failed({ target }),
      }),
    }),
    GotClientTabsMessage: ({ message: tabsMessage }) =>
      foldClientTabs(model, tabsMessage),
  })

// VIEW

const clientLabel: Record<AgentClient, string> = {
  ClaudeCode: 'Claude Code',
  ClaudeDesktop: 'Claude Desktop',
  Cursor: 'Cursor',
  Grok: 'Grok',
  ChatGpt: 'ChatGPT',
  Other: 'Other',
}

const copyLabel = (model: Model, target: CopyTarget): string =>
  CopyFeedback.match(model.copy, {
    Idle: () => 'Copy',
    Copied: copied => (copied.target === target ? 'Copied' : 'Copy'),
    Failed: failed => (failed.target === target ? 'Copy failed' : 'Copy'),
  })

const copyButtonView = (
  model: Model,
  target: CopyTarget,
  what: string,
  h: HtmlBuilder<Message>,
): Html =>
  h.button(
    [
      h.Type('button'),
      h.Class('key shrink-0'),
      h.AriaLabel(`Copy ${what}`),
      h.OnClick(Message.ClickedCopy({ target })),
    ],
    [copyLabel(model, target)],
  )

const copyStatusView = (model: Model, h: HtmlBuilder<Message>): Html =>
  h.p(
    [h.Class('sr-only'), h.AriaLive('polite')],
    [
      CopyFeedback.match(model.copy, {
        Idle: () => '',
        Copied: () => 'Copied to clipboard.',
        Failed: () =>
          'Couldn’t copy. Select the text and copy it by hand instead.',
      }),
    ],
  )

const snippetView = (
  model: Model,
  target: CopyTarget,
  what: string,
  text: string,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [h.Class('flex flex-col gap-2')],
    [
      h.div(
        [h.Class('flex items-center justify-between gap-3')],
        [
          h.span([h.Class('label')], [what]),
          copyButtonView(model, target, what, h),
        ],
      ),
      h.pre(
        [
          h.Class(
            'lcd overflow-x-auto p-3 text-xs leading-relaxed whitespace-pre select-all',
          ),
        ],
        [h.code([], [text])],
      ),
    ],
  )

const valueRowView = (
  model: Model,
  target: CopyTarget,
  what: string,
  text: string,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [h.Class('flex flex-col gap-1')],
    [
      h.span([h.Class('label')], [what]),
      h.div(
        [h.Class('flex items-center gap-2')],
        [
          h.code(
            [
              h.Class(
                'lcd min-w-0 flex-1 overflow-x-auto px-3 py-2.5 text-xs whitespace-nowrap select-all',
              ),
            ],
            [text],
          ),
          copyButtonView(model, target, what, h),
        ],
      ),
    ],
  )

const noteView = (text: string, h: HtmlBuilder<Message>): Html =>
  h.p([h.Class('text-sm text-ink-soft')], [text])

const stepsView = (
  steps: ReadonlyArray<string>,
  h: HtmlBuilder<Message>,
): Html =>
  h.ol(
    [h.Class('flex list-decimal flex-col gap-1 pl-5 text-sm')],
    Array.map(steps, step => h.li([], [step])),
  )

const clientPanelView = (
  model: Model,
  client: AgentClient,
  endpoints: Endpoints,
  h: HtmlBuilder<Message>,
): Html => {
  const keyText = keyTextOf(model)
  const textOf = (target: CopyTarget) => snippetText(target, endpoints, keyText)
  const snippet = (target: CopyTarget, what: string) =>
    snippetView(model, target, what, textOf(target), h)
  const value = (target: CopyTarget, what: string) =>
    valueRowView(model, target, what, textOf(target), h)

  const content: Record<AgentClient, () => ReadonlyArray<Html>> = {
    ClaudeCode: () => [
      noteView('Run this once in your terminal.', h),
      snippet('ClaudeCodeCommand', 'Terminal command'),
    ],
    ClaudeDesktop: () => [
      stepsView(
        [
          'In Claude, open Settings, then Connectors, and choose Add custom connector.',
          'Paste the server address below.',
          'For sign-in, pick API key, send it as “Authorization: Bearer”, and paste your key.',
        ],
        h,
      ),
      value('McpUrl', 'Server address'),
      value('Secret', 'Key'),
      noteView(
        'Or, if you edit claude_desktop_config.json by hand (needs Node.js), add this:',
        h,
      ),
      snippet('ClaudeDesktopConfig', 'Config file'),
    ],
    Cursor: () => [
      noteView(
        'Add this to ~/.cursor/mcp.json (every project) or .cursor/mcp.json (one project).',
        h,
      ),
      snippet('CursorConfig', 'mcp.json'),
    ],
    Grok: () => [
      noteView(
        'For developers using the xAI API. Add this MCP tool to a Responses API request. Change the model and input to suit.',
        h,
      ),
      snippet('GrokRequest', 'xAI request'),
    ],
    ChatGpt: () => [
      noteView(
        'The ChatGPT app can’t use a key yet: its custom connectors only offer sign-in with OpenAI’s OAuth or no sign-in at all.',
        h,
      ),
      noteView(
        'Developers can connect through the OpenAI Responses API. Change the model and input to suit.',
        h,
      ),
      snippet('OpenAiRequest', 'OpenAI request'),
    ],
    Other: () => [
      noteView(
        'For any agent that supports remote MCP servers or plain HTTP. In an app, look for its custom MCP connector settings.',
        h,
      ),
      value('McpUrl', 'MCP server address'),
      value('AuthHeader', 'Header'),
      value('OpenApiUrl', 'HTTP API description (OpenAPI)'),
      value('LlmsTxtUrl', 'Guide for agents (llms.txt)'),
      noteView(
        'Chat apps whose connectors only take an address and then ask you to sign in aren’t supported yet.',
        h,
      ),
    ],
  }

  return h.div([h.Class('flex flex-col gap-3 pt-3')], content[client]())
}

const connectView = (
  model: Model,
  heading: string,
  h: HtmlBuilder<Message>,
): Html =>
  Option.match(model.maybeOrigin, {
    onNone: () => h.empty,
    onSome: origin =>
      h.div(
        [h.Class('flex flex-col gap-3')],
        [
          h.h3([h.Class('label')], [heading]),
          h.submodel({
            slotId: model.clientTabs.id,
            model: model.clientTabs,
            view: ClientTabs.view,
            viewInputs: {
              tabs: agentClients,
              selectedValue: model.client,
              ariaLabel: 'Agent app',
              toView: ({ tablist, tabs, activeIndex }) =>
                h.div(
                  [],
                  [
                    h.div(
                      [...tablist, h.Class('flex flex-wrap gap-2')],
                      Array.map(tabs, tab =>
                        h.button(
                          [
                            ...tab.tab,
                            h.Class(
                              tab.isActive
                                ? 'key key-ink min-h-10 px-3'
                                : 'key min-h-10 px-3',
                            ),
                          ],
                          [clientLabel[tab.value]],
                        ),
                      ),
                    ),
                    Option.match(Array.get(tabs, activeIndex), {
                      onNone: () => h.empty,
                      onSome: tab =>
                        h.div(
                          [...tab.panel],
                          [
                            clientPanelView(
                              model,
                              tab.value,
                              endpointsFor(origin),
                              h,
                            ),
                          ],
                        ),
                    }),
                  ],
                ),
            },
            toParentMessage: message =>
              Message.GotClientTabsMessage({ message }),
          }),
        ],
      ),
  })

const newKeyPanelView = (
  model: Model,
  name: string,
  secret: Redacted.Redacted<string>,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Role('region'),
      h.AriaLabel('Your new key'),
      h.Class(
        'flex flex-col gap-4 rounded-xl border-2 border-signal bg-white/60 p-4',
      ),
    ],
    [
      h.div(
        [h.Class('flex flex-col gap-1')],
        [
          h.p([h.Class('label text-signal')], [`New key · ${name}`]),
          h.p(
            [h.Role('alert'), h.Class('text-sm font-medium')],
            [
              'Copy this key now. It won’t be shown again. If you lose it, revoke it and make a new one.',
            ],
          ),
        ],
      ),
      valueRowView(model, 'Secret', 'Key', Redacted.value(secret), h),
      connectView(model, 'Connect your agent', h),
      h.div(
        [h.Class('flex justify-end')],
        [
          h.button(
            [
              h.Type('button'),
              h.Class('key key-signal'),
              h.OnClick(Message.ClickedDone()),
            ],
            ['Done'],
          ),
        ],
      ),
    ],
  )

const createFormView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const isCreating = model.create._tag === 'Creating'
  return h.form(
    [h.Class('flex flex-col gap-2'), h.OnSubmit(Message.SubmittedNewKey())],
    [
      h.label([h.Class('label'), h.For('agent-key-name')], ['New key name']),
      h.div(
        [h.Class('flex gap-2')],
        [
          h.input([
            h.Id('agent-key-name'),
            h.Class('field min-w-0 flex-1'),
            h.Placeholder('e.g. Claude, Grok'),
            h.Autocomplete('off'),
            h.Value(model.draftName),
            h.Disabled(isCreating),
            h.AriaDescribedBy('agent-key-name-hint'),
            h.OnInput(value => Message.ChangedKeyName({ value })),
          ]),
          h.button(
            [
              h.Type('submit'),
              h.Class('key key-signal'),
              h.Disabled(isCreating),
            ],
            [isCreating ? 'Creating…' : 'Create'],
          ),
        ],
      ),
      h.p(
        [h.Id('agent-key-name-hint'), h.Class('text-xs text-ink-faint')],
        ['Name it after the agent, so you know which key to revoke later.'],
      ),
      CreateForm.match(model.create, {
        Idle: () => h.empty,
        Creating: () => h.empty,
        Failed: ({ reason }) =>
          h.p([h.Role('alert'), h.Class('text-sm text-signal')], [reason]),
      }),
    ],
  )
}

const keyRowActionsView = (
  model: Model,
  key: AgentKey,
  h: HtmlBuilder<Message>,
): Html => {
  const revokeButton = h.button(
    [
      h.Type('button'),
      h.Class('key min-h-10 px-3'),
      h.AriaLabel(`Revoke ${key.name}`),
      h.Disabled(Option.isSome(revokingIdOf(model.revoke))),
      h.OnClick(Message.ClickedRevoke({ agentKeyId: key.id })),
    ],
    ['Revoke'],
  )
  return Revoke.match(model.revoke, {
    Idle: () => revokeButton,
    Confirming: ({ agentKeyId }) =>
      agentKeyId === key.id
        ? h.div(
            [h.Class('flex flex-col gap-2')],
            [
              h.p(
                [h.Class('text-sm')],
                [
                  `Revoke ${key.name}? Any agent using it loses access right away.`,
                ],
              ),
              h.div(
                [h.Class('flex flex-wrap gap-2')],
                [
                  h.button(
                    [
                      h.Type('button'),
                      h.Class('key key-signal min-h-10 px-3'),
                      h.OnClick(
                        Message.ClickedConfirmRevoke({ agentKeyId: key.id }),
                      ),
                    ],
                    ['Yes, revoke'],
                  ),
                  h.button(
                    [
                      h.Type('button'),
                      h.Class('key min-h-10 px-3'),
                      h.OnClick(Message.ClickedKeepKey()),
                    ],
                    ['Keep it'],
                  ),
                ],
              ),
            ],
          )
        : revokeButton,
    Revoking: ({ agentKeyId }) =>
      agentKeyId === key.id
        ? h.span([h.Class('label'), h.AriaLive('polite')], ['Revoking…'])
        : revokeButton,
    Failed: ({ agentKeyId, reason }) =>
      agentKeyId === key.id
        ? h.div(
            [h.Class('flex flex-col items-start gap-2')],
            [
              h.p([h.Role('alert'), h.Class('text-sm text-signal')], [reason]),
              revokeButton,
            ],
          )
        : revokeButton,
  })
}

const keysListView = (
  model: Model,
  keys: ReadonlyArray<AgentKey>,
  h: HtmlBuilder<Message>,
): Html =>
  Array.match(keys, {
    onEmpty: () => h.p([h.Class('label py-4 text-center')], ['No keys yet']),
    onNonEmpty: nonEmptyKeys =>
      h.ul(
        [h.Class('divide-y divide-alu-dark'), h.AriaLabel('Agent keys')],
        Array.map(nonEmptyKeys, key =>
          h.keyed('li')(
            key.id,
            [h.Class('flex flex-col gap-2 py-3 sm:flex-row sm:items-center')],
            [
              h.div(
                [h.Class('flex min-w-0 flex-1 flex-col gap-0.5')],
                [
                  h.div(
                    [h.Class('flex items-baseline gap-2')],
                    [
                      h.span([h.Class('truncate font-medium')], [key.name]),
                      h.code(
                        [h.Class('font-mono text-xs text-ink-soft')],
                        [`${key.prefix}…`],
                      ),
                    ],
                  ),
                  h.p(
                    [h.Class('text-xs text-ink-soft')],
                    [
                      `Created ${formatDate(key.createdAt)} · Last used ${Option.match(
                        key.maybeLastUsedAt,
                        { onNone: () => 'never', onSome: formatDate },
                      )}`,
                    ],
                  ),
                ],
              ),
              keyRowActionsView(model, key, h),
            ],
          ),
        ),
      ),
  })

export const view = Submodel.defineView<Model, Message>((model, h): Html =>
  h.section(
    [
      h.Class('panel flex flex-col gap-5 p-4 sm:p-5'),
      h.AriaLabelledBy('agents-heading'),
    ],
    [
      h.div(
        [h.Class('flex flex-col gap-2')],
        [
          h.h2([h.Id('agents-heading'), h.Class('sr-only')], ['Agents']),
          h.p(
            [h.Class('text-sm text-ink-soft')],
            [
              'Let an AI agent manage your songs, lyrics, takes and albums. Each agent gets its own key with full control, so only give one to agents you trust. Revoke it any time.',
            ],
          ),
        ],
      ),
      NewKey.match(model.newKey, {
        Hidden: () => createFormView(model, h),
        Showing: ({ name, secret }) => newKeyPanelView(model, name, secret, h),
      }),
      h.div(
        [h.Class('flex flex-col gap-1')],
        [
          h.h3([h.Class('label')], ['Your keys']),
          asyncView(model.keys, keys => keysListView(model, keys, h), h),
        ],
      ),
      NewKey.match(model.newKey, {
        Hidden: () => connectView(model, 'Connect your agent', h),
        Showing: () => h.empty,
      }),
      copyStatusView(model, h),
    ],
  ),
)

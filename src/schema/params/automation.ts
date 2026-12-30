// An automation (hostd/automation/automation.ts): what starts it, where it runs and what it does. Also hostd's RPC params of the
// automation domain (schema/params/params.ts PARAMS). A new source or action is one more member of its union.
import { z } from 'zod'

import type { Method } from '../../protocol.ts'
import {
  DUCK_EVENTS,
  fixedPlace,
  FORGE_AUTHORS,
  FORGE_EVENTS,
  isPrEvent,
  MAX_AUTOMATIONS,
} from '../../protocol/automation.ts'
import { BOT_KINDS } from '../../protocol/bot.ts'
import { bool, groupId, intRange, isStr, machineId, peerHost, rule, str } from '../settings.ts'
import { helperId, MAX_SEND, P, agent, chars, filled, permission, rid, sessionId, token } from './base.ts'

const TABLE = { error: 'a table' }
// A uuid that the client mints: it names a folder too (<home>/auto/<id>).
export const automationId = rule<string>(
  'an automation id',
  (v) => isStr(v) && /^[0-9a-f-]{36}$/.test(v),
).brand<'AutomationId'>()
export type AutomationId = z.infer<typeof automationId>

// tz: an IANA zone, the human's when they wrote it: hosts in other zones run it at the same moment.
const CRON = { cron: chars(1, 200), tz: chars(1, 100) }
const occurs = ({ cron, tz }: { cron: string; tz: string }) => {
  try {
    return !!Bun.cron.parse(cron, Date.now(), { tz })
  } catch {
    return false
  }
}
const OCCURS = { error: 'a cron expression of 5 fields that occurs, and a time zone' }
export const schedule = z.strictObject({ kind: z.literal('schedule'), ...CRON }, TABLE).refine(occurs, OCCURS)
// what happens on a host of the automation, in one of its places
const duckdock = z.strictObject(
  { kind: z.literal('duckdock'), event: z.enum(DUCK_EVENTS, { error: 'an event of duckdock' }) },
  TABLE,
)
// what happens on GitHub or GitLab, in the repositories that are its places. branch: a PR's base; label: one that the
// PR or the issue has
export const forge = z
  .strictObject(
    {
      kind: z.literal('forge'),
      event: z.enum(FORGE_EVENTS, { error: 'an event of a forge' }),
      author: z.enum(FORGE_AUTHORS, { error: 'me, team or all' }),
      branch: chars(1, 250).optional(),
      label: chars(1, 250).optional(),
    },
    TABLE,
  )
  .refine((s) => s.event !== 'label-added' || !!s.label, { error: 'a label for label-added' })
  .refine((s) => !s.branch || isPrEvent(s.event), { error: 'a branch for a PR only' })
// before 0.16.0: a messenger's bot was an automation. A library may still have one: nothing runs it, and no screen shows it.
const botKind = z.enum(BOT_KINDS, { error: 'a messenger' })
const bot = z.strictObject({ kind: z.literal('bot'), bot: botKind, approve: bool, foreman: bool.optional() }, TABLE)
const source = z.discriminatedUnion('kind', [schedule, duckdock, forge, bot], { error: 'a source' })
export type Schedule = z.infer<typeof schedule>
export type ForgeSource = z.infer<typeof forge>
export type AutomationSource = z.infer<typeof source>

// groups: none left once the last one is deleted, and then no host has it.
const hosts = z.discriminatedUnion(
  'kind',
  [
    z.strictObject({ kind: z.literal('all') }),
    z.strictObject({ kind: z.literal('groups'), ids: z.array(groupId).max(100) }),
    z.strictObject({ kind: z.literal('machines'), ids: z.array(machineId).min(1).max(100) }),
  ],
  { error: 'the hosts' },
)
// own: a folder that hostd keeps for this automation, for work without a project.
const place = z.discriminatedUnion(
  'kind',
  [
    z.strictObject({ kind: z.literal('repo'), origin: chars(1, 2000) }),
    z.strictObject({ kind: z.literal('folder'), path: chars(1, 2000) }),
    z.strictObject({ kind: z.literal('own') }),
  ],
  { error: 'a place' },
)
export type AutomationPlace = z.infer<typeof place>

// scripts: names of the project's [scripts.run], in order. command: the human's own, where no project has scripts.
const exec = z.union(
  [z.strictObject({ scripts: z.array(filled).min(1).max(20) }), z.strictObject({ command: chars(1, 20_000) })],
  { error: 'scripts or a command' },
)
export type AutomationExec = z.infer<typeof exec>
// Where the commands run, as a chat's box (schema/settings.ts boxChoice): in a container on another host, in a sandbox, or
// both. The human who saves it lets the automation's hosts in there. pool: its sandbox is on any host of the pool. A run's:
// with its check, in a container of its own.
const box = { host: peerHost.optional(), sandbox: bool.optional(), pool: z.literal(true).optional() }
const action = z.discriminatedUnion(
  'kind',
  [
    z.strictObject({
      kind: z.literal('chat'),
      prompt: chars(0, MAX_SEND), // none: a bot's, whose task is the human's message
      agent,
      permission,
      reply: bool.optional(), // its answer goes to the PR or the issue as a comment
      plan: bool.optional(), // starts in plan mode: it changes nothing till the human approves its plan
      model: str.optional(),
      effort: str.optional(),
      fast: bool.optional(),
      options: z.record(z.string(), str, TABLE).optional(),
      // The chat works in its name: with its instruction, memory, agent, model and permission, not those above.
      helper: helperId.optional(),
      ...box,
    }),
    z.strictObject({ kind: z.literal('run'), exec, ...box }),
    // to one chat of the one host it names
    z.strictObject({ kind: z.literal('send'), session: sessionId, text: chars(1, MAX_SEND) }),
    // a ticket in the project's tracker, then on its factory line
    z.strictObject({ kind: z.literal('ticket'), title: chars(1, 255), body: chars(0, 30_000) }),
  ],
  { error: 'an action' },
)
export type AutomationAction = z.infer<typeof action>

export const automation = z
  .strictObject(
    {
      id: automationId,
      name: chars(1, 100),
      on: bool,
      sources: z.array(source).max(1), // none: only the human's own runs
      hosts,
      places: z.array(place).min(1).max(50),
      check: exec.optional(), // before the action: exit 0 goes on, 75 (EX_TEMPFAIL) says there is no work
      action,
      memory: bool.optional(), // its chats keep notes between runs (hostd/notes/agent.ts)
      draft: sessionId.optional(), // the chat whose agent proposes it: no host gets it till the human puts it without
    },
    TABLE,
  )
  .refine((a) => !a.draft || !a.on, { error: 'a draft, which is off' })
  .refine((a) => !a.memory || (a.action.kind === 'chat' && !a.action.helper), {
    error: 'a memory for an automation that starts a chat in no bot’s name',
  })
  .refine(
    ({ action: x, hosts: h }) => x.kind !== 'chat' || !x.helper || (h.kind === 'machines' && h.ids.length === 1),
    { error: 'one host for a bot: it is on that host alone' },
  )
  .refine(
    (a) => {
      const execs = [a.check, a.action.kind === 'run' ? a.action.exec : undefined].filter((x) => !!x)
      return execs.every((x) => a.places.every((p) => p.kind !== ('command' in x ? 'repo' : 'own')))
    },
    { error: "a repository runs its own scripts, and the automation's own folder a command" },
  )
  .refine(
    (a) => {
      const place = fixedPlace(a.sources[0]?.kind, a.action.kind)
      return (
        !place || (a.hosts.kind === 'machines' && a.hosts.ids.length === 1 && a.places.every((p) => p.kind === place))
      )
    },
    { error: 'one host for a message, a ticket, a forge or a bot, and a repository for the last three' },
  )
  .refine(
    ({ sources: [s], action, check }) =>
      s?.kind === 'bot'
        ? action.kind === 'chat' && !action.reply && !check
        : action.kind !== 'chat' || !!action.prompt.trim(),
    { error: 'a task; a bot starts a chat, with no check and no comment' },
  )
  .refine(
    ({ action: x, places }) =>
      (x.kind !== 'run' && x.kind !== 'chat') || (!x.host && !x.sandbox) || places.every((p) => p.kind === 'repo'),
    { error: 'a repository for another host or a sandbox: they get the files that git sees' },
  )
  .refine(({ action: x }) => (x.kind !== 'run' && x.kind !== 'chat') || !x.pool || (!!x.sandbox && !x.host), {
    error: 'a sandbox and no host for the pool',
  })
export type Automation = z.infer<typeof automation>
const itemOf = {
  origin: chars(1, 2000),
  kind: z.enum(['pr', 'issue', 'release'], { error: 'pr, issue or release' }),
  id: chars(1, 250),
}

const automations = z.array(automation).max(MAX_AUTOMATIONS)
// The library's automations.json (hostd/kits/library.ts), beside kits.json.
export const automationsJson = z.strictObject({ automations }, TABLE)

const drafted = z.discriminatedUnion(
  'kind',
  [
    z
      .strictObject({ kind: z.literal('chat'), prompt: chars(1, MAX_SEND) })
      .describe('Start a new chat of your agent with this prompt'),
    z
      .strictObject({ kind: z.literal('send'), text: chars(1, MAX_SEND) })
      .describe('Send this text to the chat that you are in'),
    z
      .strictObject({
        kind: z.literal('run'),
        exec,
        sandbox: bool
          .describe(
            "Run in a sandbox: a clean copy of the project, without the project's secrets or the host's files. Its changes are dropped. Only for a project with a git remote",
          )
          .optional(),
      })
      .describe('Run scripts, or a command'),
    z
      .strictObject({ kind: z.literal('ticket'), title: chars(1, 255), body: chars(0, 30_000) })
      .describe("Make a ticket in the project's tracker and put it on its factory line"),
  ],
  { error: 'an action' },
)

export const AUTOMATION_PARAMS = {
  'bot.list': P({}),
  'bot.connect': P({
    kind: botKind,
    tokens: z.record(z.string(), chars(1, 500), TABLE),
    lang: chars(1, 20),
    helper: helperId.optional(), // before 0.17.0: a messenger spoke for one bot; now it hears words with no name
  }),
  'bot.set': P({ kind: botKind, approve: bool, foreman: bool }),
  'bot.link': P({ kind: botKind }),
  'bot.remove': P({ kind: botKind }),
  'automation.agent_draft': P({
    ...token,
    name: chars(1, 100).describe('Short, in the words of the human. A draft of the same name is replaced'),
    cron: chars(1, 200).describe('When it runs: a cron expression of 5 fields'),
    tz: chars(1, 100).describe("The IANA time zone of cron; this computer's if unset").optional(),
    where: z
      .enum(['project', 'own'], { error: 'project or own' })
      .describe("project: this chat's project, if unset. own: an empty folder of its own, for work without a project")
      .optional(),
    check: exec
      .describe(
        'Runs before the action. Exit code 0: go on; 75: there is no work, so the action does not run. scripts: names of the [scripts.run] of a project with a git remote, which takes no command. command: a shell line, for where: own or a project without a remote',
      )
      .optional(),
    action: drafted,
  }),
  'automation.list': P({}),
  'automation.put': P({ automation }),
  'automation.toggle': P({ id: automationId, on: bool }),
  'automation.delete': P({ id: automationId }),
  'automation.next': P(CRON).refine(occurs, OCCURS),
  'automation.sync': P({ automations }),
  'automation.runs': P({
    id: automationId.optional(),
    limit: intRange(1, 200).optional(),
  }),
  'automation.items': P({ source: forge, repos: z.array(chars(1, 2000)).max(50) }),
  'automation.run': P({ ...rid, id: automationId, item: z.strictObject(itemOf, TABLE).optional() }),
} satisfies Partial<Record<Method, z.ZodType>>

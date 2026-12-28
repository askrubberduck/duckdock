import { builtIn, isAgent, traitsOf } from '../agents.ts'
import { type MsgKey, t, tn } from '../i18n/index.ts'
import { asAutomationId } from '../ids.ts'
import {
  type Automation,
  type AutomationExec,
  type AutomationPlace,
  type AutomationSource,
  type BotKind,
  type DuckEvent,
  fixedPlace,
  type ForgeAuthor,
  type ForgeEvent,
  type ForgeSource,
  type HelperId,
  isPrEvent,
  type MachineId,
  type PermissionMode,
  type SessionId,
} from '../protocol.ts'
import { cronOf, myZone, scheduleText, WHEN, type When, whenOf } from './automation-when.ts'
import { autoLine, placesText, type Repo } from './automations.ts'
import { type BoxPick, boxPickName } from './box.ts'
import { AGENT_NAME } from './look.ts'
import { type Slot, slotOf } from './models.ts'
// The automation's form: its fields, the automation that they make, the sentence under them, and the templates.
import { labOn } from './scope.ts'

// The form: every field of each action, so that a switch between them loses nothing.
export const SOURCES = ['schedule', 'forge', 'bot', 'duckdock'] as const satisfies readonly AutomationSource['kind'][]
export type Source = (typeof SOURCES)[number]
export type AutoForm = {
  id: Automation['id']
  name: string // '': autoName's
  on: boolean
  source: Source
  when: When // a schedule's, with tz
  tz: string
  event: DuckEvent // duckdock's
  git: ForgeEvent // a forge's, with who, branch and label; null: no such condition
  who: ForgeAuthor
  branch: string | null
  label: string | null
  bot: BotKind // a messenger's, with approve
  approve: boolean
  foreman: boolean // with approve: the factory's questions too
  hosts: Automation['hosts']
  place: AutomationPlace['kind']
  repos: string[] // origins
  folder: string
  act: Automation['action']['kind']
  text: string // the prompt, the message or the ticket's body
  title: string
  slot: Slot
  permission: PermissionMode
  plan: boolean
  reply: boolean
  exec: ExecForm
  box: BoxPick // where its commands run
  session: SessionId | null
  check: ExecForm | null
  memory: boolean
  helper?: HelperId // the chat works in its name: with its model, permission and memory
}
type ExecForm = { scripts: string[]; command: string }
const NO_EXEC: ExecForm = { scripts: [], command: '' }
// On one host: on each more of them the whole task runs again.
export const blankForm = (slot: Slot, host?: MachineId): AutoForm => ({
  id: asAutomationId(crypto.randomUUID()),
  name: '',
  on: true,
  source: 'schedule',
  when: WHEN,
  tz: myZone(),
  event: 'chat-ended',
  git: 'pr-new',
  who: 'team',
  branch: null,
  label: null,
  bot: 'slack',
  approve: true,
  foreman: labOn('factory'),
  hosts: { kind: 'machines', ids: host ? [host] : [] },
  place: 'repo',
  repos: [],
  folder: '',
  act: 'chat',
  text: '',
  title: '',
  slot,
  permission: 'auto',
  plan: false,
  reply: false,
  exec: NO_EXEC,
  box: {},
  session: null,
  check: null,
  memory: true,
})
// The name of one that the human gave none: when it runs, and in what. Its own text alone, so that formOf knows it again.
const NAME_MAX = 100
export const autoName = (a: Pick<Automation, 'sources' | 'action' | 'places'>) =>
  autoLine(a, []).slice(0, NAME_MAX).trim()
const execForm = (x: AutomationExec): ExecForm => ({ ...NO_EXEC, ...x })
// A draft opens on: the human who saves it accepts it.
export function formOf(a: Automation, slot: Slot): AutoForm {
  const { action: x, places } = a,
    [s] = a.sources
  return {
    ...blankForm(slot),
    id: a.id,
    name: a.name === autoName(a) ? '' : a.name,
    on: a.on || !!a.draft,
    ...(s?.kind === 'schedule' && { when: whenOf(s.cron), tz: s.tz }),
    ...(s?.kind === 'duckdock' && { source: s.kind, event: s.event }),
    ...(s?.kind === 'forge' && {
      source: s.kind,
      git: s.event,
      who: s.author,
      branch: s.branch ?? null,
      label: s.label ?? null,
    }),
    ...(s?.kind === 'bot' && { source: s.kind, bot: s.bot, approve: s.approve, foreman: !!s.foreman }),
    hosts: a.hosts,
    place: places[0]!.kind,
    repos: places.flatMap((p) => (p.kind === 'repo' ? [p.origin] : [])),
    folder: places.find((p) => p.kind === 'folder')?.path ?? '',
    act: x.kind,
    ...(x.kind === 'chat' && {
      text: x.prompt,
      permission: x.permission,
      plan: !!x.plan,
      reply: !!x.reply,
      slot: slotOf(x),
      helper: x.helper,
    }),
    ...(x.kind === 'send' && { text: x.text, session: x.session }),
    ...(x.kind === 'run' && { exec: execForm(x.exec) }),
    ...((x.kind === 'run' || x.kind === 'chat') && { box: { to: x.host, sandbox: x.sandbox } }),
    ...(x.kind === 'ticket' && { title: x.title, text: x.body }),
    check: a.check ? execForm(a.check) : null,
    memory: a.memory ?? !!a.draft,
  }
}
// a helper lives on one host
export const oneHost = (f: Pick<AutoForm, 'source' | 'act' | 'helper'>) => !!fixedPlace(f.source, f.act) || !!asOf(f)
export const asOf = (f: Pick<AutoForm, 'act' | 'helper'>) => (f.act === 'chat' ? f.helper : undefined)
export const placeOf = (f: Pick<AutoForm, 'source' | 'act' | 'place'>) => fixedPlace(f.source, f.act) ?? f.place
// The forge's source as the form has it so far.
export const gitSource = (f: Pick<AutoForm, 'git' | 'who' | 'branch' | 'label'>): ForgeSource => {
  const branch = isPrEvent(f.git) && f.branch?.trim(),
    label = f.git !== 'release-new' && f.label?.trim()
  return {
    kind: 'forge',
    event: f.git,
    author: f.git === 'release-new' ? 'all' : f.who,
    ...(branch && { branch }),
    ...(label && { label }),
  }
}
// A release takes no comment.
export const canReply = (f: Pick<AutoForm, 'source' | 'act' | 'git'>) =>
  f.source === 'forge' && f.act === 'chat' && f.git !== 'release-new'
// The run's agent gets what happened under the task: not under a slash command (hostd's withEvent), nor in a ticket.
export const tellsEvent = (f: Pick<AutoForm, 'source' | 'act' | 'text'>) =>
  f.source !== 'schedule'
  && f.source !== 'bot'
  && (f.act === 'chat' || f.act === 'send')
  && !f.text.trimStart().startsWith('/')
// Whether the scripts are what runs: a folder can hold a project of its own, so those that it has stay till taken off.
export const byScripts = (place: AutomationPlace['kind'], x: ExecForm) =>
  place === 'repo' || (place === 'folder' && !x.command.trim() && x.scripts.length > 0)
// A container gets the files that git sees, so only a repository's commands go into one, and a chat's need an agent that
// can call it. The form keeps the pick meanwhile.
export const canBox = (f: Pick<AutoForm, 'source' | 'act' | 'place' | 'slot'>) =>
  placeOf(f) === 'repo' && (f.act === 'run' || (f.act === 'chat' && traitsOf(f.slot.agent).longMcp))
export const boxOf = (f: Pick<AutoForm, 'source' | 'act' | 'place' | 'slot' | 'box'>): BoxPick =>
  canBox(f) ? f.box : {}
// Whether an edit leaves alone where the commands run, and for which hosts and places.
export const sameBox = (a: Automation, b: Automation) => {
  const of = ({ action: x, hosts, places }: Automation) =>
    JSON.stringify([hosts, places, (x.kind === 'run' || x.kind === 'chat') && [x.host, !!x.sandbox]])
  return of(a) === of(b)
}
// was: what the human edits, for the parts that the form does not show. A field that lacks its value: its label.
export function automationOf(f: AutoForm, was?: Automation): Automation | { lacks: MsgKey } {
  const text = f.text.trim(),
    cron = cronOf(f.when),
    source: AutomationSource =
      f.source === 'schedule'
        ? { kind: 'schedule', cron, tz: f.tz }
        : f.source === 'forge'
          ? gitSource(f)
          : f.source === 'bot'
            ? { kind: 'bot', bot: f.bot, approve: f.approve, ...(f.approve && f.foreman && { foreman: true }) }
            : { kind: 'duckdock', event: f.event }
  const place = placeOf(f)
  const exec = (x: ExecForm): AutomationExec | null =>
    byScripts(place, x)
      ? x.scripts.length
        ? { scripts: x.scripts }
        : null
      : x.command.trim()
        ? { command: x.command.trim() }
        : null
  const run = exec(f.exec),
    check = f.check && exec(f.check)
  const lacks: MsgKey | false | undefined =
    (f.source === 'schedule' && !cron && 'auto.f.when')
    || (f.source === 'forge' && f.git === 'label-added' && !f.label?.trim() && 'auto.f.label')
    || (((place === 'repo' && !f.repos.length) || (place === 'folder' && !f.folder.trim())) && 'auto.f.place')
    || (f.act === 'send' && !f.session && 'auto.f.chat')
    || (oneHost(f) && !(f.hosts.kind === 'machines' && f.hosts.ids.length === 1) && 'auto.f.hosts')
    || (f.hosts.kind !== 'all' && !f.hosts.ids.length && 'auto.f.hosts')
    || (f.act === 'ticket' && !f.title.trim() && 'auto.f.title')
    || (f.act === 'run' ? !run && 'auto.f.exec' : f.act !== 'ticket' && f.source !== 'bot' && !text && 'auto.f.task')
    || (!!f.check && !check && 'auto.f.check')
  if (lacks) return { lacks }
  // a host that the human has just picked has no address yet: its save finds that (automation-reads.ts)
  const { to, sandbox } = boxOf(f),
    box = { ...(typeof to === 'object' && { host: to }), ...(sandbox && { sandbox }) }
  const helper = asOf(f),
    // hostd takes a helper's own agent: one over ACP has no place in an automation's action
    slot: AutoForm['slot'] = helper && !isAgent(f.slot.agent) ? { agent: 'claude', model: '' } : f.slot,
    { agent, model, effort, fast } = slot,
    options = was?.action.kind === 'chat' && was.action.agent === agent && was.action.options
  const a = {
    id: f.id,
    on: f.on,
    sources: [source],
    hosts: f.hosts,
    places:
      place === 'repo'
        ? f.repos.map((origin) => ({ kind: 'repo', origin }))
        : [place === 'folder' ? { kind: 'folder', path: f.folder.trim() } : { kind: 'own' }],
    ...(check && { check }),
    ...(f.act === 'chat' && f.memory && !helper && { memory: true }),
    action:
      f.act === 'chat'
        ? {
            kind: 'chat',
            prompt: text,
            agent: builtIn(agent),
            permission: f.permission,
            ...(canReply(f) && f.reply && { reply: true }),
            ...(f.plan && traitsOf(agent).plan && { plan: true }),
            ...(model && { model }),
            ...(effort && { effort }),
            ...(fast && { fast }),
            ...(options && { options }),
            ...(helper && { helper }),
            ...box,
          }
        : f.act === 'send'
          ? { kind: 'send', session: f.session!, text }
          : f.act === 'run'
            ? { kind: 'run', exec: run!, ...box }
            : { kind: 'ticket', title: f.title.trim(), body: text },
  } satisfies Omit<Automation, 'name'>
  return { ...a, name: f.name.trim() || autoName(a) }
}

// One sentence of what will happen, under the form.
export function sumText(
  a: Automation,
  o: { hosts: string; repos: readonly Repo[]; chat?: string; agent?: string; box: BoxPick }, // agent: a helper's
): string {
  if (!a.on) return t('auto.sum.off')
  const { action: x } = a,
    act =
      x.kind === 'chat'
        ? t(x.plan ? 'auto.sum.plan' : 'auto.sum.chat', { agent: o.agent ?? AGENT_NAME[x.agent] })
        : x.kind === 'send'
          ? t('auto.sum.send', { chat: o.chat ?? '—' })
          : x.kind === 'ticket'
            ? t('auto.sum.ticket')
            : 'scripts' in x.exec
              ? tn('auto.sum.scripts', x.exec.scripts.length, { names: x.exec.scripts.join(', ') })
              : t('auto.sum.command'),
    [s] = a.sources,
    onPr = x.kind === 'chat' && !x.plan && s?.kind === 'forge' && isPrEvent(s.event) && s.event !== 'pr-merged',
    what = onPr ? t('auto.sum.onPr', { what: act }) : act,
    box = boxPickName(o.box, '')
  return [
    t('auto.sum.line', { when: scheduleText(a), what }),
    box && `${t('box.on')} ${box}`,
    placesText(a, o.repos),
    o.hosts,
  ]
    .filter(Boolean)
    .join(' · ')
}

// The ready ones, by their i18n keys: the human picks the project and the hosts.
type Template = {
  id: 'prs' | 'checks' | 'issues' | 'deps' | 'digest' | 'night'
  when?: Partial<When>
  git?: ForgeEvent
  script?: string
}
export const TEMPLATES: readonly Template[] = [
  { id: 'prs', git: 'pr-pushed' },
  { id: 'checks', git: 'pr-checks' },
  { id: 'issues', git: 'issue-new' },
  { id: 'deps', when: { k: 'weekly', day: 1 } },
  { id: 'digest', when: { k: 'weekdays' } },
  { id: 'night', when: { k: 'daily', time: '02:00' }, script: 'test' },
]
export const templateForm = (x: Template, slot: Slot, host?: MachineId): AutoForm => ({
  ...blankForm(slot, host),
  name: t(`auto.tpl.${x.id}`),
  when: { ...WHEN, ...x.when },
  ...(x.git && { source: 'forge', git: x.git }),
  ...(x.script
    ? { act: 'run', exec: { scripts: [x.script], command: '' } }
    : { text: t(`auto.tpl.${x.id}.text` as MsgKey) }),
})

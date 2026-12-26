// The automation's form: its fields, the automation that they make, the sentence under them, and the templates.
import { AGENT_TRAITS } from '../agents.ts'
import { type MsgKey, t, tn } from '../i18n/index.ts'
import { asAutomationId } from '../ids.ts'
import {
  type Automation,
  type AutomationExec,
  type AutomationPlace,
  type AutomationSource,
  type DuckEvent,
  type MachineId,
  type PermissionMode,
  type SessionId,
} from '../protocol.ts'
import { cronOf, myZone, scheduleText, WHEN, type When, whenOf } from './automation-when.ts'
import { autoLine, placesText, type Repo } from './automations.ts'
import { AGENT_NAME } from './look.ts'
import { type Slot, slotOf } from './models.ts'

// The form: every field of each action, so that a switch between them loses nothing.
export const SOURCES = ['schedule', 'duckdock'] as const satisfies readonly AutomationSource['kind'][]
export type Source = (typeof SOURCES)[number]
export type AutoForm = {
  id: Automation['id']
  name: string // '': autoName's
  on: boolean
  source: Source
  when: When // a schedule's, with tz
  tz: string
  event: DuckEvent // duckdock's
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
  exec: ExecForm
  sandbox: boolean
  session: SessionId | null
  check: ExecForm | null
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
  exec: NO_EXEC,
  sandbox: false,
  session: null,
  check: null,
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
    hosts: a.hosts,
    place: places[0]!.kind,
    repos: places.flatMap((p) => (p.kind === 'repo' ? [p.origin] : [])),
    folder: places.find((p) => p.kind === 'folder')?.path ?? '',
    act: x.kind,
    ...(x.kind === 'chat' && {
      text: x.prompt,
      permission: x.permission,
      plan: !!x.plan,
      slot: slotOf(x),
    }),
    ...(x.kind === 'send' && { text: x.text, session: x.session }),
    ...(x.kind === 'run' && { exec: execForm(x.exec), sandbox: !!x.sandbox }),
    ...(x.kind === 'ticket' && { title: x.title, text: x.body }),
    check: a.check ? execForm(a.check) : null,
  }
}
// A message goes to one chat and a ticket to one host's line: the form asks for one host.
export const oneHost = (act: AutoForm['act']) => act === 'send' || act === 'ticket'
// A message needs no place, and a ticket a repository: the form asks for none.
export const placeOf = (f: Pick<AutoForm, 'act' | 'place'>) =>
  f.act === 'send' ? 'own' : f.act === 'ticket' ? 'repo' : f.place
// The run's agent gets what happened under the task: not under a slash command (hostd's withEvent), nor in a ticket.
export const tellsEvent = (f: Pick<AutoForm, 'source' | 'act' | 'text'>) =>
  f.source !== 'schedule' && (f.act === 'chat' || f.act === 'send') && !f.text.trimStart().startsWith('/')
// Whether the scripts are what runs: a folder can hold a project of its own, so those that it has stay till taken off.
export const byScripts = (place: AutomationPlace['kind'], x: ExecForm) =>
  place === 'repo' || (place === 'folder' && !x.command.trim() && x.scripts.length > 0)
// A sandbox gets the files that git sees, so only a repository can run in one. The switch keeps its place meanwhile.
export const inSandbox = (f: Pick<AutoForm, 'act' | 'place' | 'sandbox'>) =>
  f.sandbox && f.act === 'run' && placeOf(f) === 'repo'
// was: what the human edits, for the parts that the form does not show. A field that lacks its value: its label.
export function automationOf(f: AutoForm, was?: Automation): Automation | { lacks: MsgKey } {
  const text = f.text.trim(),
    cron = cronOf(f.when),
    source: AutomationSource =
      f.source === 'schedule' ? { kind: 'schedule', cron, tz: f.tz } : { kind: 'duckdock', event: f.event }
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
    || (((place === 'repo' && !f.repos.length) || (place === 'folder' && !f.folder.trim())) && 'auto.f.place')
    || (f.act === 'send' && !f.session && 'auto.f.chat')
    || (oneHost(f.act) && !(f.hosts.kind === 'machines' && f.hosts.ids.length === 1) && 'auto.f.hosts')
    || (f.hosts.kind !== 'all' && !f.hosts.ids.length && 'auto.f.hosts')
    || (f.act === 'ticket' && !f.title.trim() && 'auto.f.title')
    || (f.act === 'run' ? !run && 'auto.f.exec' : f.act !== 'ticket' && !text && 'auto.f.task')
    || (!!f.check && !check && 'auto.f.check')
  if (lacks) return { lacks }
  const { agent, model, effort, fast } = f.slot,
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
    action:
      f.act === 'chat'
        ? {
            kind: 'chat',
            prompt: text,
            agent,
            permission: f.permission,
            ...(f.plan && AGENT_TRAITS[agent].plan && { plan: true }),
            ...(model && { model }),
            ...(effort && { effort }),
            ...(fast && { fast }),
            ...(options && { options }),
          }
        : f.act === 'send'
          ? { kind: 'send', session: f.session!, text }
          : f.act === 'run'
            ? { kind: 'run', exec: run!, ...(inSandbox(f) && { sandbox: true }) }
            : { kind: 'ticket', title: f.title.trim(), body: text },
  } satisfies Omit<Automation, 'name'>
  return { ...a, name: f.name.trim() || autoName(a) }
}

// One sentence of what will happen, under the form.
export function sumText(a: Automation, o: { hosts: string; repos: readonly Repo[]; chat?: string }): string {
  if (!a.on) return t('auto.sum.off')
  const { action: x } = a,
    act =
      x.kind === 'chat'
        ? t(x.plan ? 'auto.sum.plan' : 'auto.sum.chat', { agent: AGENT_NAME[x.agent] })
        : x.kind === 'send'
          ? t('auto.sum.send', { chat: o.chat ?? '—' })
          : x.kind === 'ticket'
            ? t('auto.sum.ticket')
            : 'scripts' in x.exec
              ? tn('auto.sum.scripts', x.exec.scripts.length, { names: x.exec.scripts.join(', ') })
              : t('auto.sum.command'),
    what = x.kind === 'run' && x.sandbox ? t('auto.sum.sandbox', { what: act }) : act
  return [t('auto.sum.line', { when: scheduleText(a), what }), placesText(a, o.repos), o.hosts]
    .filter(Boolean)
    .join(' · ')
}

// The ready ones, by their i18n keys: the human picks the project and the hosts.
type Template = { id: 'prs' | 'deps' | 'digest' | 'night'; when: Partial<When>; script?: string }
export const TEMPLATES: readonly Template[] = [
  { id: 'prs', when: { k: 'hourly' } },
  { id: 'deps', when: { k: 'weekly', day: 1 } },
  { id: 'digest', when: { k: 'weekdays' } },
  { id: 'night', when: { k: 'daily', time: '02:00' }, script: 'test' },
]
export const templateForm = (x: Template, slot: Slot, host?: MachineId): AutoForm => ({
  ...blankForm(slot, host),
  name: t(`auto.tpl.${x.id}`),
  when: { ...WHEN, ...x.when },
  ...(x.script
    ? { act: 'run', exec: { scripts: [x.script], command: '' } }
    : { text: t(`auto.tpl.${x.id}.text` as MsgKey) }),
})

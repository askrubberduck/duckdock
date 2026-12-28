// Automations: a source's event makes one run in each place of each host. Free of zod and node imports: the app
// bundles it.
import type {
  Automation,
  AutomationAction,
  AutomationId,
  AutomationPlace,
  AutomationSource,
  ForgeSource,
} from '../params-automation-schema.ts'
import type { SessionId, WorkspaceId } from '../params-schema.ts'
import type { GroupId, MachineId } from '../settings-schema.ts'
import { HostError } from './rpc.ts'

export type {
  Automation,
  AutomationAction,
  AutomationExec,
  AutomationId,
  AutomationPlace,
  AutomationSource,
  ForgeSource,
  Schedule,
} from '../params-automation-schema.ts'

// What happens on a host that starts an automation (hostd/automation-watch.ts). Chats are the human's own.
export const DUCK_EVENTS = ['chat-ended', 'chat-failed', 'script-failed', 'factory-waits', 'factory-done'] as const
export type DuckEvent = (typeof DUCK_EVENTS)[number]

// What happens in a repository on GitHub or GitLab (hostd/automation-forge.ts). label-added: on a PR or an issue.
export const FORGE_EVENTS = [
  'pr-new',
  'pr-pushed',
  'pr-review',
  'pr-checks',
  'pr-merged',
  'issue-new',
  'label-added',
  'release-new',
] as const
export type ForgeEvent = (typeof FORGE_EVENTS)[number]
// Whose PRs and issues count. team: those who may write to the repository.
export const FORGE_AUTHORS = ['me', 'team', 'all'] as const
export type ForgeAuthor = (typeof FORGE_AUTHORS)[number]
export type ItemKind = 'pr' | 'issue' | 'release'
export const isPrEvent = (e: ForgeEvent) => e.startsWith('pr-')
// The lists of the forge that an event is in.
export const kindsOf = (e: ForgeEvent): ItemKind[] =>
  isPrEvent(e) ? ['pr'] : e === 'issue-new' ? ['issue'] : e === 'release-new' ? ['release'] : ['pr', 'issue']
// A PR, an issue or a published release, as its forge's port reads it (forges.ts recent). at: when it was made, a
// release published.
export type ForgeItem = {
  kind: ItemKind
  id: string // its number, a release's tag
  title: string
  url: string
  body: string
  author: string
  me: boolean // the login's own
  team: boolean
  labels: string[]
  labeled?: Record<string, number> // when it got a label, by the label in lower case, where the forge tells
  open: boolean
  at: number
  updated: number
  pr?: {
    head: string
    base: string
    sha: string
    crossRepo: boolean
    own: boolean // its branch is in the repository or in the author's own fork: nobody else pushes to it
    draft: boolean
    asked: boolean // the login's review is requested
    failed: boolean // its checks ended on sha, and some failed
    merged?: number
  }
}
// The item that a run is for, and the menu of those that one could start for. pr: only one of the login's own or of the
// team: a chat works on its code, whose hooks, agent settings and scripts run by themselves. Never a stranger's, nor one
// from another's fork (own).
export type RunItem = Pick<ForgeItem, 'kind' | 'id' | 'title' | 'url'> & {
  pr?: Pick<NonNullable<ForgeItem['pr']>, 'head' | 'base' | 'crossRepo'>
}
export const itemRef = (x: Pick<RunItem, 'kind' | 'id'>) => (x.kind === 'release' ? x.id : `#${x.id}`)
// What of an item the source has not told yet: '' while the item is not its, else a mark that changes when the event
// comes again.
export function forgeMark(s: ForgeSource, x: ForgeItem): string {
  const has = (l?: string) => !l || x.labels.some((y) => y.toLowerCase() === l.toLowerCase())
  if (x.kind !== 'release') {
    if (!(s.author === 'all' || x.me || (s.author === 'team' && x.team)) || !has(s.label)) return ''
    if (s.branch && x.pr && x.pr.base !== s.branch) return ''
    if (s.event === 'pr-merged' ? !x.pr?.merged : !x.open) return ''
  }
  switch (s.event) {
    case 'pr-new':
      return x.pr!.draft ? '' : '1'
    case 'pr-pushed':
      return x.pr!.draft ? '' : x.pr!.sha
    case 'pr-review':
      return x.pr!.asked ? '1' : ''
    case 'pr-checks':
      return x.pr!.failed ? x.pr!.sha : ''
    default:
      return '1'
  }
}

// What started a run. key: the event's own id, one run of a place for each; at: when it happened (a schedule's: when
// it was due). text: what happened, its first line for the journal; others wrote parts of it, so it is untrusted, and
// redacted. A bot's is the human's own task.
export type AutomationEvent = {
  source: 'schedule' | 'manual' | 'duckdock' | 'forge' | 'bot'
  key: string
  at: number
  text?: string
  item?: RunItem // a forge's
}

// starting: the check runs, or the chat is being made; a hostd that died there left unknown, never tried again. A
// running chat's run ends as its first turn does.
export type RunState = 'queued' | 'starting' | 'running' | 'ok' | 'error' | 'skipped' | 'unknown'
export const RUN_ACTIVE = ['queued', 'starting', 'running'] as const satisfies readonly RunState[]
export const RUN_RAN = ['ok', 'error', 'unknown'] as const satisfies readonly RunState[] // it ended, and was not skipped
// Why a run was skipped. overlap: the place's last one still runs or waits for the human (an event's: RUN_QUEUE of
// them do); nothing: the check found no work; waits: a message now would answer for the human, or give up the wait for
// its agent's limit; place: this host has no such repository, folder or chat; hold: hostd started with the human's hold;
// helper: the helper is gone or does not work in the project; spent: its dollars of the day are.
// gone, off: the automation left this host, or was turned off (the Labs too), while the run was queued.
export type RunSkip = 'overlap' | 'waits' | 'nothing' | 'place' | 'hold' | 'gone' | 'off' | 'helper' | 'spent' | 'bots'
export type AutomationRun = AutomationEvent & {
  id: number // grows: a newer run's is greater
  automation: AutomationId
  place: AutomationPlace
  state: RunState
  skip?: RunSkip
  unsent?: true // a bot's: something of its dialog did not reach the messenger
  note?: string // the agent's last answer or the output's end; an error's text; redacted
  session?: SessionId
  workspace?: WorkspaceId
  ticket?: string // the key that a ticket action made
  startedAt?: number
  endedAt?: number
}
// An automation on one host: next, when its schedule is due (absent: off, or no schedule); stopped: the places that
// failed RUN_FAILS times in a row, still till the human's own run. looked: when the forge last answered for each of its
// repositories; blind: why one does not.
export type AutomationHere = {
  id: AutomationId
  next?: number
  stopped: AutomationPlace[]
  looked?: number
  blind?: string
}
export const RUN_FAILS = 3
// The human started it themselves: no count of failures and no queue's end holds it.
export const byHuman = (s: AutomationEvent['source']) => s === 'manual' || s === 'bot'
export const botOf = ({ sources: [s] }: Pick<Automation, 'sources'>) => (s?.kind === 'bot' ? s : undefined)
// The bot (helper.ts) whose work it is.
export const actsAs = ({ action }: Pick<Automation, 'action'>) => (action.kind === 'chat' ? action.helper : undefined)
export const RUN_QUEUE = 20 // the runs of a place that events may have under way; past it an event is skipped
export const RUN_SLOTS = 2 // the runs at work on a host at once; the others wait in the queue

export const MAX_AUTOMATIONS = 500
// The one kind of place that it may have, on one host; undefined: any, on any hosts. A forge's event, a bot's task and a
// ticket are in a repository, each host would tell of a forge's event, and a message goes to a chat of one host.
export const fixedPlace = (
  source: AutomationSource['kind'] | undefined,
  act: AutomationAction['kind'],
): 'repo' | 'own' | undefined =>
  source === 'forge' || source === 'bot' || act === 'ticket' ? 'repo' : act === 'send' ? 'own' : undefined
// Whether a host takes part: machine is its library's id, group its host group (groups.ts groupOf).
export const automationOn = (a: Pick<Automation, 'hosts' | 'draft'>, machine: MachineId, group: GroupId) =>
  !a.draft
  && (a.hosts.kind === 'all'
    || (a.hosts.kind === 'groups' ? a.hosts.ids.includes(group) : a.hosts.ids.includes(machine)))
// Equal places have equal texts: the schema fixes the order of their keys.
export const samePlace = (a: AutomationPlace, b: AutomationPlace) => JSON.stringify(a) === JSON.stringify(b)
// The changes of the library's list (hostd and the mock); read refuses while the library may not change.
export function automationEdits(read: () => Automation[], write: (all: Automation[]) => void) {
  const must = (id: AutomationId) => {
    const all = read(),
      a = all.find((x) => x.id === id)
    if (!a) throw new HostError('absent', `no automation ${id}`)
    return { all, a }
  }
  return {
    put({ automation: a }: { automation: Automation }) {
      const all = read(),
        had = all.some((x) => x.id === a.id)
      const bot = botOf(a),
        host = JSON.stringify(a.hosts),
        rival = bot && all.find((x) => x.id !== a.id && botOf(x)?.bot === bot.bot && JSON.stringify(x.hosts) === host)
      if (rival) throw new HostError('refused', `${rival.name} already takes the messages of this bot`)
      if (!had && all.length >= MAX_AUTOMATIONS)
        throw new HostError('refused', `at most ${MAX_AUTOMATIONS} automations`)
      write(had ? all.map((x) => (x.id === a.id ? a : x)) : [...all, a])
      return {}
    },
    // A paired device may switch one: a draft becomes an automation only as the human puts it, whole.
    toggle({ id, on }: { id: AutomationId; on: boolean }) {
      const { all, a } = must(id)
      if (a.draft) throw new HostError('refused', `${a.name} is a draft`)
      write(all.map((x) => (x === a ? { ...a, on } : x)))
      return {}
    },
    delete({ id }: { id: AutomationId }) {
      const { all, a } = must(id)
      write(all.filter((x) => x !== a))
      return {}
    },
  }
}
export const offGroup = (all: readonly Automation[], group: GroupId): Automation[] =>
  all.map((a) =>
    a.hosts.kind === 'groups' ? { ...a, hosts: { ...a.hosts, ids: a.hosts.ids.filter((x) => x !== group) } } : a,
  )

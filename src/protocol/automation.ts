// Automations: a source's event makes one run in each place of each host. Free of zod and node imports: the app
// bundles it.
import type { Automation, AutomationId, AutomationPlace } from '../params-automation-schema.ts'
import type { SessionId, WorkspaceId } from '../params-schema.ts'
import type { GroupId, MachineId } from '../settings-schema.ts'
import { HostError } from './rpc.ts'

export type {
  Automation,
  AutomationExec,
  AutomationId,
  AutomationPlace,
  AutomationSource,
  Schedule,
} from '../params-automation-schema.ts'

// What happens on a host that starts an automation (hostd/automation-watch.ts). Chats are the human's own.
export const DUCK_EVENTS = ['chat-ended', 'chat-failed', 'script-failed', 'factory-waits', 'factory-done'] as const
export type DuckEvent = (typeof DUCK_EVENTS)[number]

// What started a run. key: the event's own id, one run of a place for each; at: when it happened (a schedule's: when
// it was due). text: what happened, its first line for the journal; others wrote parts of it, so it is untrusted, and
// redacted.
export type AutomationEvent = {
  source: 'schedule' | 'manual' | 'duckdock'
  key: string
  at: number
  text?: string
}

// starting: the check runs, or the chat is being made; a hostd that died there left unknown, never tried again. A
// running chat's run ends as its first turn does.
export type RunState = 'queued' | 'starting' | 'running' | 'ok' | 'error' | 'skipped' | 'unknown'
export const RUN_ACTIVE = ['queued', 'starting', 'running'] as const satisfies readonly RunState[]
export const RUN_RAN = ['ok', 'error', 'unknown'] as const satisfies readonly RunState[] // it ended, and was not skipped
// Why a run was skipped. overlap: the place's last one still runs or waits for the human (an event's: RUN_QUEUE of
// them do); nothing: the check found no
// work; waits: a message now would answer for the human, or give up the wait for its agent's limit; place: this host
// has no such repository, folder or chat; hold: hostd started with the human's hold; gone, off: the automation left
// this host, or was turned off (the Labs too), while the run was queued.
export type RunSkip = 'overlap' | 'waits' | 'nothing' | 'place' | 'hold' | 'gone' | 'off'
export type AutomationRun = AutomationEvent & {
  id: number // grows: a newer run's is greater
  automation: AutomationId
  place: AutomationPlace
  state: RunState
  skip?: RunSkip
  note?: string // the agent's last answer or the output's end; an error's text; redacted
  session?: SessionId
  workspace?: WorkspaceId
  ticket?: string // the key that a ticket action made
  startedAt?: number
  endedAt?: number
}
// An automation on one host: next, when its schedule is due (absent: off, or no schedule); stopped: the places that
// failed RUN_FAILS times in a row, still till the human's own run.
export type AutomationHere = { id: AutomationId; next?: number; stopped: AutomationPlace[] }
export const RUN_FAILS = 3
export const RUN_QUEUE = 20 // the runs of a place that events may have under way; past it an event is skipped
export const RUN_SLOTS = 2 // the runs at work on a host at once; the others wait in the queue

export const MAX_AUTOMATIONS = 500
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

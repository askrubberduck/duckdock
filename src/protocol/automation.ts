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
  Schedule,
} from '../params-automation-schema.ts'

// What started a run. key: the event's own id, one run of a place for each; at: when it happened (a schedule's: when
// it was due).
export type AutomationEvent = { source: 'schedule' | 'manual'; key: string; at: number }

// starting: the check runs, or the chat is being made; a hostd that died there left unknown, never tried again. A
// running chat's run ends as its first turn does.
export type RunState = 'queued' | 'starting' | 'running' | 'ok' | 'error' | 'skipped' | 'unknown'
export const RUN_ACTIVE = ['queued', 'starting', 'running'] as const satisfies readonly RunState[]
// Why a run was skipped. overlap: the place's last one still runs or waits for the human; nothing: the check found no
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
export const RUN_SLOTS = 2 // the runs at work on a host at once; the others wait in the queue

export const MAX_AUTOMATIONS = 500
// Whether a host takes part: machine is its library's id, group its host group (groups.ts groupOf).
export const automationOn = (a: Pick<Automation, 'hosts' | 'draft'>, machine: MachineId, group: GroupId) =>
  !a.draft
  && (a.hosts.kind === 'all'
    || (a.hosts.kind === 'groups' ? a.hosts.ids.includes(group) : a.hosts.ids.includes(machine)))
// The library's list after a change (hostd and the mock).
export function putAutomation(all: readonly Automation[], a: Automation) {
  if (all.some((x) => x.id === a.id)) return all.map((x) => (x.id === a.id ? a : x))
  if (all.length >= MAX_AUTOMATIONS) throw new HostError('refused', `at most ${MAX_AUTOMATIONS} automations`)
  return [...all, a]
}
// A paired device may switch one: a draft becomes an automation only as the human puts it, whole.
export function switched(a: Automation, on: boolean): Automation {
  if (a.draft) throw new HostError('refused', `${a.name} is a draft`)
  return { ...a, on }
}
export const offGroup = (all: readonly Automation[], group: GroupId): Automation[] =>
  all.map((a) =>
    a.hosts.kind === 'groups' ? { ...a, hosts: { ...a.hosts, ids: a.hosts.ids.filter((x) => x !== group) } } : a,
  )

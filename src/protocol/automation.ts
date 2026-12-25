// Automations: a source's event makes one run in each place of each host. Free of zod and node imports: the app
// bundles it.
import type { AutomationId, AutomationPlace } from '../params-automation-schema.ts'
import type { SessionId, WorkspaceId } from '../params-schema.ts'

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
// work; place: this host has no such repository or folder; hold: hostd started with the human's hold; gone, off:
// the automation left this host, or was turned off (the Labs too), while the run was queued.
export type RunSkip = 'overlap' | 'nothing' | 'place' | 'hold' | 'gone' | 'off'
export type AutomationRun = AutomationEvent & {
  id: number // grows: a newer run's is greater
  automation: AutomationId
  place: AutomationPlace
  state: RunState
  skip?: RunSkip
  note?: string // the agent's last answer or the output's end; an error's text; redacted
  session?: SessionId
  workspace?: WorkspaceId
  startedAt?: number
  endedAt?: number
}
// An automation on one host: next, when its schedule is due (absent: off, or no schedule); stopped: the places that
// failed RUN_FAILS times in a row, still till the human's own run.
export type AutomationHere = { id: AutomationId; next?: number; stopped: AutomationPlace[] }
export const RUN_FAILS = 3
export const RUN_SLOTS = 2 // the runs at work on a host at once; the others wait in the queue

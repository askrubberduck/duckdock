import type { AutomationHere, AutomationRun } from './automation.ts'

// JSON-RPC methods of a host's automations (hostd/automation.ts): name -> result (rpc.ts Methods).
export interface AutomationMethods {
  // All the automations of this host, from the library's route (client/kit-sync.ts): one not in the list goes. A hub's
  // member takes them only from its hub (kind hub).
  'automation.sync': {}
  // The journal, newest first, and how each automation stands here. A change sends automations.
  'automation.runs': { automations: AutomationHere[]; runs: AutomationRun[] }
  // The human's «Run now», in each of its places, turned off or not. kind absent: this host does not have it.
  'automation.run': {}
}

import type { Automation, AutomationHere, AutomationRun } from './automation.ts'

// JSON-RPC methods of automations: name -> result (rpc.ts Methods).
export interface AutomationMethods {
  // The library's (hostd/kit-library.ts), on the kits' source as kit.list: every host's. put makes one or replaces it
  // whole. Each change sends kits {library: true}, and client/kit-sync.ts takes it to the hosts. kind absent: none
  // of that id.
  'automation.list': { automations: Automation[] }
  'automation.put': {}
  'automation.toggle': {}
  'automation.delete': {}
  // The MCP server's automation_draft (hostd/kit-agent.ts), token as kit.agent_save's: one more in the list, off and
  // with draft, on the caller's host. The human puts it without draft, or deletes it. No other method of an agent's.
  'automation.agent_draft': { replaced: boolean }
  // The rest is each host's own (hostd/automation.ts).
  // All the automations of this host, from the library's route (client/kit-sync.ts): one not in the list goes. A hub's
  // member takes them only from its hub (kind hub).
  'automation.sync': {}
  // The journal, newest first, and how each automation stands here. A change sends automations.
  'automation.runs': { automations: AutomationHere[]; runs: AutomationRun[] }
  // The human's «Run now», in each of its places, turned off or not. kind absent: this host does not have it.
  'automation.run': {}
}

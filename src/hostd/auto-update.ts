// hostd's own updates of the host's tools and agents, by the human's rule (settings/settings.ts autoUpdate): what tool.updates
// offers, one at a time through the host's queue, as the human's own update runs.
import { installable } from '../install-cmd.ts'
import { type AcpId, type AutoUpdate, isAcpId, type Result, type Tool } from '../protocol.ts'

// Whether the rule lets an update start now. A window's times are the host's; one past midnight ends the next day.
function allows(rule: AutoUpdate, busy: () => boolean, now: Date) {
  if (rule === 'off') return false
  if (rule === 'quiet') return !busy()
  const [from, to] = rule.split('-') as [string, string]
  const at = [now.getHours(), now.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':')
  return from < to ? at >= from && at < to : at >= from || at < to
}

// idle: resolves once the host's queue has run what it holds; update: queues one.
export function createAutoUpdate(o: {
  rule: () => AutoUpdate
  busy: () => boolean
  updates: () => Promise<Pick<Result<'tool.updates'>, 'latest'>>
  idle: () => Promise<void>
  update: (t: Tool | AcpId) => void
  now?: () => Date
}) {
  // The version last tried of each tool: a failed one would run, and toast, at each tick. The human runs it again.
  const tried = new Map<Tool | AcpId, string>()
  let running = false,
    stopped = false
  const may = () => !stopped && allows(o.rule(), o.busy, o.now?.() ?? new Date())
  async function round() {
    const { latest } = await o.updates()
    for (const [tool, version] of Object.entries(latest) as [Tool | AcpId, string][]) {
      if (!(installable(tool) || isAcpId(tool)) || tried.get(tool) === version) continue
      await o.idle()
      if (!may()) return // a chat began, the window ended or the human turned it off meanwhile
      tried.set(tool, version)
      o.update(tool)
    }
  }
  return {
    async tick() {
      if (running || !may()) return
      running = true
      await round().finally(() => (running = false))
    },
    stop: () => void (stopped = true),
  }
}

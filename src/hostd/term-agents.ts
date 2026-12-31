// What an agent in a terminal does by its own word (AgentLive), for one that sends no status there. terms.ts puts it over
// the pane's own. Asked as the agent's folder of sessions changes, while hostd knows of a terminal. At most once a
// second: a turn shorter than that may show no `done`.
import { type FSWatcher, watch } from 'node:fs'

import { claudeLive } from '../adapters/index.ts'
import { limits } from '../node/limits.ts'
import { type AgentLive, type ProgramSaid, type ProgramStatus, saidAt } from '../protocol.ts'

// By the agent's process group: what it said shows only while that group is in front, so never on another program.
const said = new Map<string, { pid: string; last: ProgramStatus; said: ProgramSaid }>()
export const agentSaid = (leader: string) => said.get(leader)?.said

// front: the group of each process, and the one in front in its terminal (none: it is a chat's, of no terminal).
export function termAgents(o: {
  front: (pids: string[]) => Promise<Map<string, { group: string; leader: string }>>
  binary: () => string | undefined
  told: () => void
}) {
  let live: AgentLive | undefined,
    eye: FSWatcher | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    looking = false,
    failed = false,
    again = false,
    first = true, // what an agent said before hostd looked calls nobody again
    over = false
  const due = new Set<string>() // the agents whose session changed
  const inTerm = async (pids: string[]) => new Map([...(await o.front(pids))].filter(([, x]) => Number(x.leader) > 0))
  async function read(pids: string[]) {
    const ours = await inTerm(pids)
    let changed = false
    for (const [group, x] of said) if (pids.includes(x.pid) && !ours.has(x.pid)) changed = said.delete(group)
    if (first || ours.size) {
      const all = await live!.list({ binary: o.binary() }),
        groups = await inTerm(all.map((x) => String(x.pid)))
      for (const x of all) {
        const pid = String(x.pid),
          group = groups.get(pid)?.group
        if (!group) continue
        const was = said.get(group),
          last = was?.pid === pid ? was.last : undefined
        if (last?.state === x.status.state && last.kind === x.status.kind) continue
        // idle after work: a turn ended
        const shown: ProgramStatus = x.status.state === 'idle' && last ? { state: 'done' } : x.status
        said.set(group, { pid, last: x.status, said: first ? { status: shown } : saidAt(shown, Date.now()) })
        changed = true
      }
      first = false
    }
    if (changed && !over) o.told()
  }
  function look() {
    if (over || looking) return
    looking = true
    const pids = [...due]
    due.clear()
    again = false
    void read(pids)
      .then(
        () => (failed = false),
        () => {
          // once more after a timeout; an agent too old to say fails again, till the next change
          again = failed = !failed
          if (again) for (const x of pids) due.add(x)
          else first = false
        },
      )
      .finally(() => {
        timer = setTimeout(() => {
          looking = false
          if (due.size || again) look()
        }, limits.termAgentsMs)
      })
  }
  const close = () => (eye?.close(), (eye = undefined))
  return {
    // Some terminal is there.
    watch: async () => {
      if (eye || over) return
      live ??= await claudeLive()
      if (eye || over) return
      try {
        eye = watch(live.dir(process.env), (_, f) => {
          const pid = /^(\d+)\.json/.exec(f ?? '')?.[1]
          if (pid) (due.add(pid), look())
        })
      } catch {
        return // the agent never ran here: the next list tries again
      }
      eye.on('error', close)
      first = again = true
      look()
    },
    rest: close, // no terminal is left
    stop: () => ((over = true), clearTimeout(timer), close()),
  }
}

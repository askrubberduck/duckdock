// The installs domain (eddy): what installs.ts follows of hostd's installs and updates (host.ops). ops: hostd's, by
// installKey; logs: a failed op's, from host.opLog; doneAt: when an op's success showed first; down: the hosts off line
// (their ops not shown, #831); away: their ops, kept aside for the return. duckdock's own run is not here: it is
// functions and a log that grows (installs.ts).
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import type { HostOp } from '../../protocol.ts'

export type OpAt = { host: string; op: HostOp }
type InstallsState = {
  ops: Record<string, OpAt>
  logs: Record<string, string>
  doneAt: Record<string, number>
  down: string[]
  away: Record<string, OpAt>
}
type InstallsActions = {
  // a host's list as hostd said it. set: the ops that are new (by key); clear: the keys whose log goes; now: every key
  // the list has (an op of the host that is not in it is gone)
  took: Reduce<{ host: string; set: Record<string, OpAt>; clear: string[]; now: string[] }>
  done: Reduce<{ key: string; at: number }> // an op's success
  logged: Reduce<{ key: string; text: string }> // a failed op's log
  drop: Reduce<{ key: string }> // an ended op dropped
  lost: Reduce<{ host: string }> // the host went off line: its ops aside, its successes forgotten
  back: Reduce<{ host: string }>
}

declare module '@askrubberduck/eddy' {
  interface Domains {
    installs: DomainType<InstallsState, InstallsActions>
  }
}

const omit = <T>(m: Record<string, T>, gone: (key: string, x: T) => boolean) =>
  Object.fromEntries(Object.entries(m).filter(([k, x]) => !gone(k, x)))

export const installs = defineDomain('installs', [], {
  state: { ops: {}, logs: {}, doneAt: {}, down: [], away: {} } as InstallsState,
  actions: {
    took: reduce((s, { input: { host, set, clear, now } }) => {
      const vanished = (k: string) => s.ops[k]?.host === host && !now.includes(k)
      return {
        ops: { ...omit(s.ops, (k) => vanished(k)), ...set },
        logs: omit(s.logs, (k) => clear.includes(k) || vanished(k)),
        away: omit(s.away, (_, x) => x.host === host),
      }
    }),
    done: reduce((s, { input: { key, at } }) => ({ doneAt: { ...s.doneAt, [key]: at } })),
    logged: reduce((s, { input: { key, text } }) => ({ logs: { ...s.logs, [key]: text } })),
    drop: reduce((s, { input: { key } }) => ({
      ops: omit(s.ops, (k) => k === key),
      logs: omit(s.logs, (k) => k === key),
    })),
    lost: reduce((s, { input: { host } }) => {
      const mine = (k: string) => s.ops[k]?.host === host
      return {
        down: s.down.includes(host) ? s.down : [...s.down, host],
        away: { ...s.away, ...omit(s.ops, (k) => !mine(k)) },
        ops: omit(s.ops, (k) => mine(k)),
        logs: omit(s.logs, (k) => mine(k)),
        doneAt: omit(s.doneAt, (k) => k.startsWith(`${host}/`)),
      }
    }),
    back: reduce((s, { input: { host } }) => ({ down: s.down.filter((h) => h !== host) })),
  },
})

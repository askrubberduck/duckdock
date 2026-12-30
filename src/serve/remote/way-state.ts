// What a running panel's way (remote/front.ts) tells the other processes that ask for its status (remote/cli.ts remoteStatus):
// a file beside the prefs, good while the process it names lives.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { PREFS } from '../../client/prefs.ts'
import type { WayId } from '../../lib/client-choices.ts'
import { type RemoteCause, type WayState, wayState } from '../../schema/serve.ts'

const file = (way: WayId) => join(dirname(PREFS), `${way}.state`)
export const tell = (way: WayId, s: Partial<WayState> = {}) =>
  writeFileSync(file(way), JSON.stringify({ pid: process.pid, ...s }))
export const untell = (way: WayId) => rmSync(file(way), { force: true })
export function told(way: WayId): WayState | undefined {
  try {
    const s = wayState.parse(JSON.parse(readFileSync(file(way), 'utf8')))
    return process.kill(s.pid, 0) ? s : undefined
  } catch {
    return // no file, or no such process
  }
}

// A reason in both forms, built in one place from one condition.
export type Why = { why: string; cause: RemoteCause }
export const LOG = () => join(dirname(PREFS), 'remote.log')
export const stopped = (what: string): Why => ({ why: `${what}: see ${LOG()}`, cause: { kind: 'stopped', log: LOG() } })

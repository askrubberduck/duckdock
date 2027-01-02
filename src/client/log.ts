// The History tab's model, shared by the TUI and the app: workspace.log as rows, newest first, each turn over the commits
// written in it.
import { useEffect, useState } from 'react'

import { isKind, type LogCommit, type LogTurn, type Result, type WorkspaceId } from '../protocol.ts'
import { msg } from './store.ts'
import type { Client } from './types.ts'

export type WsLog = Result<'workspace.log'>
// A commit stands under its turn. loose: the head over commits of no turn (the human's, or an older hostd's all).
export type LogRow = { k: 'turn'; turn: LogTurn } | { k: 'commit'; c: LogCommit } | { k: 'loose' }

const same = (c: LogCommit, x: LogTurn) => c.turn?.session === x.session && c.turn.turn === x.turn

export function logRows({ commits, turns }: WsLog): LogRow[] {
  const groups = [
    ...turns.map((turn) => ({
      at: turn.at,
      rows: [
        { k: 'turn' as const, turn },
        ...commits.filter((c) => same(c, turn)).map((c) => ({ k: 'commit' as const, c })),
      ] as LogRow[],
    })),
    ...commits
      .filter((c) => !turns.some((x) => same(c, x)))
      .map((c) => ({ at: c.at, rows: [{ k: 'commit', c }] as LogRow[] })),
  ].sort((a, b) => b.at - a.at)
  const loose = (r?: LogRow) => r?.k === 'commit' // a group that no turn heads
  // with no turns at all the head would say nothing
  return groups.flatMap(({ rows }, i) =>
    turns.length && loose(rows[0]) && !loose(groups[i - 1]?.rows[0]) ? [{ k: 'loose' as const }, ...rows] : rows,
  )
}

// A workspace's log, read while on and again as again changes; the last one stays meanwhile. A hostd before
// workspace.log (before 0.19.0) gives the commits of workspace.diff alone.
export function useLog(
  client: Client,
  host: string,
  ws: WorkspaceId | undefined,
  on: boolean,
  again: unknown[],
  delay = 0,
) {
  const at = `${host}/${ws}`
  const [got, setGot] = useState<{ at: string; log?: WsLog; err?: string }>()
  useEffect(() => {
    if (!on || !ws) return
    let live = true
    const ask = () =>
      client
        .call(host, 'workspace.log', { id: ws })
        .catch(async (e) => {
          if (!isKind(e, 'unknown_method')) throw e
          const { commits } = await client.call(host, 'workspace.diff', { id: ws, uncommitted: true })
          return { commits, turns: [] }
        })
        .then(
          (log) => live && setGot({ at, log }),
          (e) => live && setGot((x) => ({ at, log: x?.at === at ? x.log : undefined, err: msg(e) })),
        )
    const timer = delay ? setTimeout(ask, delay) : void ask()
    return () => void ((live = false), clearTimeout(timer))
  }, [at, on, ...again])
  return got?.at === at ? got : undefined
}

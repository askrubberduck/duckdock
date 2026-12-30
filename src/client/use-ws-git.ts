// A workspace's git as the app and the TUI show it: its status kept current, and the diff a changes view shows.
import { useEffect, useRef, useState } from 'react'

import { Duration } from '../lib/time.ts'
import {
  isKind,
  type DiffAt,
  type DiffCommit,
  type DiffSides,
  type DiffStat,
  type SessionId,
  type WorkspaceId,
  type WorkspaceStatus,
} from '../protocol.ts'
import { diffParams } from './changes.ts'
import { clear, notify } from './notices.ts'
import { readHost, readKey, useDomainValue } from './scope.ts'
import { state } from './store.ts'
import { key, type Client } from './types.ts'

// The diff picked, fetched again whenever anything in asked changes (a refresh tick or a branch switch counts). for:
// what the shown diff was asked for; a revert goes to that workspace and base with the diff's own at (hostd refuses
// it if the tree's base, HEAD or branch moved), and only while it is still what is picked. on false: not fetched.
// Its host down (the app starting, a reconnect): no toast, the last diff stays, and it is asked again once the host is back.
// onCount: given the files of each diff fetched. The diff shows only while it is of the selection now picked (host,
// workspace, branch, pick, and the chat for a turn): a refresh keeps it, another pick shows none till its diff lands.
// commits: the workspace's last listed, kept across picks so the picks stay offered. delay: the ask waits it, so a cursor that moves on asks nothing.
export function useDiff(
  client: Client,
  host: string,
  ws: WorkspaceId | '', // '': none, with on false
  branch: string | null,
  chatId: SessionId | undefined,
  pick: string,
  tick: string,
  onCount: ((n: number) => void) | undefined,
  on = true,
  delay = 0,
) {
  // workspace.diff's result (commits: absent while no ask has answered; a failed one keeps the last list), and what was asked
  const [res, setRes] = useState<{
    patch: string
    stat: DiffStat[]
    at?: DiffAt
    sides?: DiffSides
    commits?: DiffCommit[]
    for: string
    sel: string
    host: string
    ws: WorkspaceId
    base?: string
  } | null>(null)
  const sel = `${host}\0${ws}\0${branch ?? ''}\0${pick.startsWith('t:') ? (chatId ?? '') : ''}\0${pick}`,
    asked = `${sel}\0${chatId ?? ''}\0${tick}`
  const up = state.hosts.find((h) => h.name === host)?.connected
  useEffect(() => {
    if (!on || !ws) return
    let live = true
    const t = diffParams(pick, chatId)
    const at = { for: asked, sel, host, ws, ...('base' in t && { base: t.base }) }
    const ask = () =>
      client.call(host, 'workspace.diff', { id: ws, ...t }).then(
        (r) => live && (setRes({ ...r, ...at }), onCount?.(r.stat.length), clear(`load:diff:${host}/${ws}`)),
        // the commits listed stay: the chip still offers them
        // serve or the host down: the rerun on reconnect fetches it
        (e: Error) =>
          live
          && !isKind(e, 'disconnected')
          && state.hosts.find((h) => h.name === host)?.connected
          && (setRes((x) => ({ patch: '', stat: [], commits: x?.commits, ...at })),
          notify(`diff: ${e?.message ?? e}`, 'error', { cause: `load:diff:${host}/${ws}` })),
      )
    const timer = delay ? setTimeout(ask, delay) : void ask()
    return () => void ((live = false), clearTimeout(timer))
  }, [asked, up, on])
  // another workspace's diff is not shown while this one's loads
  const mine = res?.host === host && res.ws === ws ? res : null
  return [mine?.sel === sel ? mine : null, asked, mine?.commits] as const
}

// A workspace's workspace.status as the hosts domain keeps it, read while on: again as host, ws or again changes, and
// as host comes back. delay: the read waits it, so a cursor that moves on reads nothing. While host is down, the kept
// status with the down text; back up, none till a read lands. err: the last failure, also while a kept status shows.
export function useWsStatus(
  call: Client['call'],
  host: string | undefined,
  ws: WorkspaceId | undefined,
  { on = true, delay = 0, again = [] }: { on?: boolean; delay?: number; again?: unknown[] } = {},
) {
  const k = readKey('wsStatus', { ws }),
    go = on && !!host && !!ws
  const { a, up } = useDomainValue('hosts', (s) => ({
    a: host ? s.by[host]?.reads[k] : undefined,
    up: !!host && !!s.by[host]?.up,
  }))
  useEffect(() => {
    if (!go) return
    const read = () => void readHost(call, host!, 'wsStatus', { ws }).catch(() => {})
    const timer = delay ? setTimeout(read, delay) : void read()
    return () => clearTimeout(timer)
  }, [host, ws, go, up, ...again])
  const st = go && ws ? ((up && a?.stale ? null : a?.v) ?? null) : null
  return { st, err: go ? (a?.err ?? '') : '' }
}

// The selected workspace's git kept current as a git client does: once its status first shows and then each minute
// while focused, its status and diff asked again (again), its remote fetched first (quietly, with fetch) when the last
// fetch is over 2 min old.
export function useGitPoll(
  call: Client['call'],
  at: { host: string; ws: WorkspaceId; up: boolean } | undefined,
  st: WorkspaceStatus | null,
  again: () => void,
  { focused = () => true, fetch = true }: { focused?: () => boolean; fetch?: boolean } = {},
) {
  const stRef = useRef(st)
  stRef.current = st
  const poll = () => {
    const st = stRef.current
    if (!at?.up) return
    if (fetch && st?.branch && st.origin && (!st.fetchedAt || Date.now() - st.fetchedAt > 2 * Duration.Minute))
      void call(at.host, 'workspace.git', { id: at.ws, op: 'fetch' }).then(again, again)
    else again()
  }
  const polled = useRef('')
  useEffect(() => {
    const k = at ? key(at.host, at.ws) : ''
    if (fetch && st && polled.current !== k) ((polled.current = k), poll())
  }, [st])
  const pollRef = useRef(poll)
  pollRef.current = poll
  useEffect(() => {
    const timer = setInterval(() => focused() && pollRef.current(), Duration.Minute)
    return () => clearInterval(timer)
  }, [at?.host, at?.ws])
}

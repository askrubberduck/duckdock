// The foreman's conversation as the app and the TUI show it, one over all the hosts: the human's words and its answers,
// what goes on, got done today or was done without the human, each at its time.
import { useEffect, useRef, useState } from 'react'

import { t } from '../../i18n/index.ts'
import {
  type FactoryLineTalk,
  type ForemanDid,
  type OthersFacts,
  HostError,
  type Params,
  type ProjectId,
  type Result,
} from '../../protocol.ts'
import { foremanOwner } from '../notes.ts'
import { msg, state } from '../store.ts'
import type { Client } from '../types.ts'
import { orStale } from './act.ts'
import { didsOf } from './foreman-did.ts'
import { doneToday, type FeedRow, goingOn } from './foreman-feed.ts'
import type { ScreenProject, ScreenTok } from './screen.ts'

// host: where the answer was made, and is kept.
export type HostTalk = FactoryLineTalk & { host: string }
export type TalkRow =
  | { k: string; ts: number; say: HostTalk }
  | { k: string; ts: number; task: FeedRow; on: boolean } // on: it goes on
  | { k: string; ts: number; did: { p: ScreenProject; d: ForemanDid } }

export const talkRows = (
  lines: readonly HostTalk[],
  toks: readonly ScreenTok[],
  projects: readonly ScreenProject[],
  now: number,
): TalkRow[] =>
  [
    ...lines.map((say) => ({ k: `say/${say.host}/${say.id}`, ts: say.ts, say })),
    ...goingOn(toks).map((task) => ({ k: `task/${task.x.k}`, ts: task.ts, task, on: true })),
    ...doneToday(toks, now).map((task) => ({ k: `task/${task.x.k}`, ts: task.ts, task, on: false })),
    ...didsOf(projects).map((did) => ({ k: `did/${did.p.host}/${did.d.id}`, ts: did.d.ts, did })),
  ].toSorted((a, b) => a.ts - b.ts)

type Call = Client['call']
// The talk of every host as one. home: the host whose foreman answers next: that of the newest words, so that it knows what was
// said, else the first that can; none: every one is off, or has spent its dollars.
export type LineTalkView = Omit<Result<'factory.chat'>, 'lines'> & {
  lines: HostTalk[]
  home?: string
  by: { host: string; v: Result<'factory.chat'> }[] // each host's own
  late: boolean
}
// A host whose link hangs holds nobody up: 'late' after SLOW_MS, and null for one that refuses.
const SLOW_MS = 3000
function soon<T>(p: Promise<T>): Promise<T | null | 'late'> {
  let x: ReturnType<typeof setTimeout>
  const late = new Promise<'late'>((done) => (x = setTimeout(() => done('late'), SLOW_MS)))
  return Promise.race([p.catch(() => null), late]).finally(() => clearTimeout(x))
}
// was: the view before: a late host stays in it as it was, and late says to read again.
export async function readTalk(call: Call, hosts: readonly string[], was?: LineTalkView): Promise<LineTalkView> {
  const all = hosts.map((host) => call(host, 'factory.chat', {}))
  if (all.length) await Promise.any(all).catch(() => all[0]) // none answers: the first one's error
  const got = await Promise.all(all.map(soon)),
    by = got.flatMap((v, n) => {
      const host = hosts[n]!
      return v === 'late' ? (was?.by.filter((x) => x.host === host) ?? []) : v ? [{ host, v }] : []
    })
  const lines = by.flatMap(({ host, v }) => v.lines.map((x) => ({ ...x, host }))).toSorted((a, b) => a.ts - b.ts),
    on = by.filter((x) => !x.v.off),
    can = on.filter((x) => !x.v.spent).map((x) => x.host),
    sum = (f: (v: Result<'factory.chat'>) => number) => on.reduce((n, x) => n + f(x.v), 0)
  return {
    ...{ by, late: got.includes('late') },
    ...{ lines, off: !on.length, spent: on.length > 0 && !can.length },
    ...{ usd: sum((v) => v.usd), maxUsd: sum((v) => v.maxUsd) },
    home: lines.findLast((x) => can.includes(x.host))?.host ?? can[0],
  }
}
// What the foreman at host does not see itself: the lines of the other hosts, and what was said there. A project of one
// name on two hosts gets its host's. A host that does not answer is left out.
export async function othersFacts(call: Call, host: string): Promise<{ also?: OthersFacts }> {
  const others = state.hosts.filter((h) => h.connected && h.name !== host),
    got = await Promise.all(
      others.map((h) => soon(call(h.name, 'factory.chat_facts', {})).then((x) => (x === 'late' ? null : x))),
    )
  const names = state.hosts.flatMap((h) => h.projects.map((p) => p.name)),
    twice = (name: string) => names.indexOf(name) !== names.lastIndexOf(name)
  const lines = got.flatMap((x, n) =>
    (x?.lines ?? []).map((l) => (twice(l.name) ? { ...l, name: `${l.name} (${others[n]!.name})` } : l)),
  )
  const silent = state.hosts.filter((h) => h.name !== host && !got[others.indexOf(h)]),
    away = silent.flatMap((h) => h.projects.map((p) => p.id))
  if (!lines.length && !away.length) return {}
  const tasks = got.flatMap((x) => x?.tasks ?? []),
    talk = got.flatMap((x) => x?.talk ?? [])
  return { also: { lines, tasks, talk, away } }
}
export const askLine = async (call: Call, host: string, text: string, again?: number) =>
  call(host, 'factory.chat_ask', { text, ...(again !== undefined && { again }), ...(await othersFacts(call, host)) })

const hostOf = (project: ProjectId) => state.hosts.find((h) => h.projects.some((p) => p.id === project))?.name
// The hosts beside the answer's that keep its order. A paired device may not write there (REMOTE_DENIED).
export const keepers = (hosts: readonly string[], { host, order }: Pick<HostTalk, 'host' | 'order'>) =>
  (order?.project ? [hostOf(order.project) ?? host] : hosts).filter((h) => h !== host)
// The human's press on a step of the answer x. hosts: those of the talk. What is for another host than the answer's is done
// there first: a failure there leaves the step open. So does a lost note on the answer's host after it: a task's step
// then answers stale on the next press, and its button stays under that answer.
export async function lineAct(
  call: Call,
  hosts: readonly string[],
  x: Pick<HostTalk, 'host' | 'id' | 'order' | 'acts'>,
  a: Omit<Params<'factory.chat_do'>, 'id'>,
) {
  const { host, id, order } = x,
    at = (a.project && hostOf(a.project)) ?? host
  const go = async () => {
    // a step goes nowhere without its host: at home it would only look done
    const of = a.project ?? (a.do === 'keep' ? order?.project : undefined)
    if (of && !hostOf(of)) throw new HostError('stale', 'its host is away')
    if (a.do !== 'keep' && a.do !== 'leave' && at !== host) await call(at, 'factory.chat_do', a)
    if (a.do === 'keep' && order) {
      const note = { kind: 'order' as const, text: order.text, ...(order.until && { until: order.until }) }
      const keep = async (h: string) => {
        const ids = order.project ? [order.project] : (await call(h, 'factory.chat_facts', {})).lines.map((l) => l.id)
        for (const o of ids) await call(h, 'notes.put', { owner: foremanOwner(o), note })
      }
      // each host is tried: one that kept it already keeps it once on the next press
      const failed = (
        await Promise.all(
          keepers(hosts, x).map((h) =>
            keep(h).then(
              () => '',
              (e) => `${h}: ${msg(e)}`,
            ),
          ),
        )
      ).filter(Boolean)
      if (failed.length) throw new Error(failed.join('\n'))
    }
    return call(host, 'factory.chat_do', { id, ...a })
  }
  // what changed: the step's task, else the order, which is the foreman's
  const title = x.acts.find((y) => y.project === a.project && y.key === a.key)?.title,
    key = title || a.key || t('foreman.name')
  return orStale(call, at, { ...(a.project && { project: a.project }), key }, go())
}

const POLL = 1500
// The talk read while it is open, again as an answer is due. hosts: the connected ones with a line; rev: what moves the
// talk there (tasks, the log, the foreman's settings). changed: the line or its memory may have moved.
export function useLineTalk(call: Call, hosts: readonly string[], rev: string, changed: () => void) {
  const [v, setV] = useState<LineTalkView>(),
    [missed, setMissed] = useState(0), // reads that failed in a row: each is tried again
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(''),
    gone = useRef(false),
    seen = useRef<LineTalkView>(undefined)
  const waits = !!v?.lines.some((x) => x.state === 'asked'),
    up = hosts.length > 0
  const load = () =>
    readTalk(call, hosts, seen.current).then(
      (r) => {
        if (gone.current) return
        setV((seen.current = r))
        setErr('')
        setMissed((n) => (r.late ? n + 1 : 0))
        if (waits && !r.lines.some((x) => x.state === 'asked')) changed() // the answer is in
      },
      (e) => gone.current || (setErr(msg(e)), setMissed((n) => n + 1)),
    )
  useEffect(() => ((gone.current = false), () => void (gone.current = true)), [])
  useEffect(() => void (up && load()), [hosts.join('\n'), rev])
  useEffect(() => {
    if (!up || !(missed || waits)) return
    const x = setTimeout(() => void load(), POLL)
    return () => clearTimeout(x)
  }, [up, v, missed])
  // true: it went through.
  const run = async (f: () => Promise<unknown>) => {
    if (busy) return false
    setBusy(true)
    setErr('')
    try {
      await f()
      await load()
      changed()
      return true
    } catch (e) {
      setErr(msg(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  return {
    v,
    err,
    busy: busy || waits,
    // again: the answer that did not come, asked where it was
    ask: (text: string, again?: HostTalk) => {
      const at = again?.host ?? v?.home
      return at ? run(() => askLine(call, at, text, again?.id)) : Promise.resolve(false)
    },
    act: (x: HostTalk, a: Omit<Params<'factory.chat_do'>, 'id'>) => run(() => lineAct(call, hosts, x, a)),
  }
}

// The foreman's conversation as the app and the TUI show it: the human's words and its answers, what goes on, got done
// today or was done without the human, each at its time.
import { useEffect, useRef, useState } from 'react'

import { t } from '../i18n/index.ts'
import type { FactoryLineTalk, ForemanDid, Params, Result } from '../protocol.ts'
import { orStale } from './factory-act.ts'
import type { ScreenProject, ScreenTok } from './factory-screen.ts'
import { doneToday, type FeedRow, goingOn } from './feed.ts'
import { didsOf } from './foreman-did.ts'
import { msg } from './store.ts'
import type { Client } from './types.ts'

export type TalkRow =
  | { k: string; ts: number; say: FactoryLineTalk }
  | { k: string; ts: number; task: FeedRow; on: boolean } // on: it goes on
  | { k: string; ts: number; did: { p: ScreenProject; d: ForemanDid } }

export const talkRows = (
  lines: readonly FactoryLineTalk[],
  toks: readonly ScreenTok[],
  projects: readonly ScreenProject[],
  now: number,
): TalkRow[] =>
  [
    ...lines.map((say) => ({ k: `say/${say.id}`, ts: say.ts, say })),
    ...goingOn(toks).map((task) => ({ k: `task/${task.x.k}`, ts: task.ts, task, on: true })),
    ...doneToday(toks, now).map((task) => ({ k: `task/${task.x.k}`, ts: task.ts, task, on: false })),
    ...didsOf(projects).map((did) => ({ k: `did/${did.p.id}/${did.d.id}`, ts: did.d.ts, did })),
  ].toSorted((a, b) => a.ts - b.ts)

const POLL = 1500
// The talk read while it is open, again as an answer is due. rev: the host's list as last read, a new one after
// each change there. changed: the line or its memory may have moved.
export function useLineTalk(call: Client['call'], host: string, up: boolean, rev: unknown, changed: () => void) {
  const [v, setV] = useState<Result<'factory.chat'>>(),
    [missed, setMissed] = useState(0), // reads that failed in a row: each is tried again
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(''),
    gone = useRef(false)
  const waits = !!v?.lines.some((x) => x.state === 'asked')
  const load = () =>
    call(host, 'factory.chat', {}).then(
      (r) => {
        if (gone.current) return
        setV(r)
        setErr('')
        setMissed(0)
        if (waits && !r.lines.some((x) => x.state === 'asked')) changed() // the answer is in
      },
      (e) => gone.current || (setErr(msg(e)), setMissed((n) => n + 1)),
    )
  useEffect(() => ((gone.current = false), () => void (gone.current = true)), [])
  useEffect(() => void (up && load()), [up, rev])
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
    ask: (text: string, again?: number) =>
      run(() => call(host, 'factory.chat_ask', { text, ...(again !== undefined && { again }) })),
    act: (id: number, a: Omit<Params<'factory.chat_do'>, 'id'>) => run(() => lineAct(call, host, id, a)),
  }
}
export const lineAct = (call: Client['call'], host: string, id: number, a: Omit<Params<'factory.chat_do'>, 'id'>) =>
  orStale(
    call,
    host,
    { ...(a.project && { project: a.project }), key: t('foreman.name') },
    call(host, 'factory.chat_do', { id, ...a }),
  )

// A workspace's terminals as the dock's tabs (dock.tsx). Those of every workspace shown stay open (and mounted) while
// another is shown. A host's own are the sidebar's (use-spaces.ts).
import { useEffect, useRef, useState } from 'react'

import { termLabel } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { clearEnds, endKey, goneUntil, pickTerm, renameTerm, setDying, setGone } from '../../client/scope.ts'
import { t } from '../../i18n/index.ts'
import { type HostTerm, isKind, type WorkspaceId } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'

interface TermPlace {
  host: string
  id: WorkspaceId
  dir: string
}
export interface OpenTerm extends TermPlace {
  tid: number
  n: number // its number in the place, the session name's
  ended?: boolean // its program ended with an error: the tab stays to be read, the terminal is gone
  opened: boolean // shown here once: mounted and attached; another of the host's list is its tab alone
  run?: number // incremented on restart to remount Term
  label?: string // an ended one's name: its terminal is gone, the name goes to the one that restart starts
}

export const DYING_MS = 5000
const GONE_MS = 10_000 // a terminal that ended here: a list read before that may still name it

// list: the place's terminals as its host has them (null: not read): those another client, or this one before its
// restart, started are tabs too. ask: a terminal whose program still runs, before it ends. closed: a tab that went.
export function useTermList(
  client: WsClient,
  at: TermPlace | null,
  list: HostTerm[] | null,
  ask: (name: string, end: () => Promise<unknown>) => void,
  closed: (tid: number) => void,
) {
  const [terms, setTerms] = useState<OpenTerm[]>([])
  const next = useRef(1)
  const [again, setAgain] = useState(0) // the list is looked at again: a name it was stale for is not any more
  const stale = (k: string) => {
    setGone(k, Date.now() + GONE_MS)
    setTimeout(() => setAgain((n) => n + 1), GONE_MS + 100)
  }
  useEffect(() => clearEnds, [])
  const id = (x: Omit<TermPlace, 'dir'> & { n: number }) => endKey(x.host, x.id, x.n)
  const here = (x: OpenTerm) => !!at && x.host === at.host && x.id === at.id
  const listed = () => (at && list ? list.filter((l) => Date.now() >= goneUntil(id({ ...at, n: l.n }))) : [])
  useEffect(() => {
    if (!at || !list) return
    const names = listed()
    setTerms((ts) => {
      // an opened one that ended elsewhere says so itself: its attach exits
      const kept = ts.filter((x) => !here(x) || x.opened || names.some((l) => l.n === x.n))
      const add = names.filter((l) => !kept.some((x) => here(x) && x.n === l.n))
      if (!add.length && kept.length === ts.length) return ts
      return [...kept, ...add.map((l) => ({ ...at, tid: next.current++, n: l.n, opened: false }))]
    })
  }, [list, at?.host, at?.id, again])
  const rowOf = (x: OpenTerm) => (here(x) ? list?.find((y) => y.n === x.n) : undefined)
  const nameOf = (x: OpenTerm) => {
    const l = rowOf(x)
    return l ? termLabel(list!, l) : (x.label ?? t('tab.shell', { id: x.n }))
  }
  const named = (tid: number, label?: string) => setTerms((ts) => ts.map((y) => (y.tid === tid ? { ...y, label } : y)))
  const name = (x: OpenTerm, label: string) =>
    renameTerm(client.call, x.host, { workspace: x.id, n: x.n }, label).catch((e) =>
      notify(isKind(e, 'unknown_method') ? t('term.old', { host: x.host }) : e),
    )
  // one started again gets its name back once its host lists it
  useEffect(() => {
    for (const x of terms)
      if (x.label && !x.ended && rowOf(x)) {
        named(x.tid)
        void name(x, x.label)
      }
  }, [list])
  return {
    terms,
    mine: terms.filter(here),
    listed, // the list's, less ones ended here
    rowOf,
    nameOf,
    // mounted from now on (a host's terminal: attached)
    mount: (tid: number) => setTerms((ts) => ts.map((y) => (y.tid === tid && !y.opened ? { ...y, opened: true } : y))),
    // Its number is free on the host, whoever started the others: tmux would attach to a taken one. Its tid; none: the
    // host did not answer.
    async add(to: TermPlace) {
      const r = await client.call(to.host, 'host.terms', {}).catch((e) => void notify(e))
      if (!r) return
      const there = new Set(r.terms.filter((x) => x.workspace === to.id).map((x) => x.n))
      const tid = next.current++
      setTerms((ts) => {
        const used = new Set(ts.filter((x) => x.host === to.host && x.id === to.id).map((x) => x.n))
        const n = pickTerm(to.host, to.id, (n) => used.has(n) || there.has(n))
        setGone(id({ ...to, n }), null)
        return [...ts, { ...to, tid, n, opened: true }]
      })
      return tid
    },
    // terminal n, which came to the workspace from the host's own (term.move). Its tid.
    take(to: TermPlace, n: number) {
      setGone(id({ ...to, n }), null) // its number may be one that ended here a moment ago
      const has = terms.find((x) => x.host === to.host && x.id === to.id && x.n === n)
      if (has && !has.ended) return has.tid // an ended one's tab gives its number up
      const tid = next.current++
      setTerms((ts) => [
        ...ts.filter((x) => x.host !== to.host || x.id !== to.id || x.n !== n),
        { ...to, tid, n, opened: true },
      ])
      return tid
    },
    // its terminal ended with an error
    end(x: OpenTerm) {
      setDying(id(x), Date.now() + DYING_MS)
      const label = rowOf(x)?.label
      setTerms((ts) => ts.map((y) => (y.tid === x.tid ? { ...y, ended: true, label } : y)))
    },
    restart(x: OpenTerm) {
      setGone(id(x), null)
      setTerms((ts) => ts.map((y) => (y.tid === x.tid ? { ...y, ended: false, run: (y.run ?? 0) + 1 } : y)))
    },
    rename: (x: OpenTerm, label: string) => (x.ended ? named(x.tid, label.trim() || undefined) : name(x, label)),
    // exited: the shell ended its tmux session; else closing the tab ends the terminal, for every client
    close(x: OpenTerm, exited = false) {
      const drop = () => (setTerms((ts) => ts.filter((y) => y.tid !== x.tid)), closed(x.tid))
      if (x.ended) return (setAgain((n) => n + 1), drop()) // its number may be another terminal's by now
      if (exited) {
        stale(id(x))
        setDying(id(x), Date.now() + DYING_MS)
        return drop()
      }
      if (goneUntil(id(x)) === Infinity) return // ending
      const end = (force: boolean): Promise<unknown> => {
        setGone(id(x), Infinity)
        return client.call(x.host, 'term.kill', { workspace: x.id, n: x.n, ...(force && { force }) }).then(
          () => (stale(id(x)), drop()),
          (e) => {
            setGone(id(x), null)
            if (isKind(e, 'busy')) return ask(nameOf(x), () => end(true))
            notify(e)
            if (isKind(e, 'disconnected')) drop() // the host is away: the tab goes here, and comes back with its list
          },
        )
      }
      void end(false)
    },
  }
}

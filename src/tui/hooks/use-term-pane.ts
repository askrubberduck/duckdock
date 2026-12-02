import { hostname } from 'node:os'

import { type EmbeddedTerminalRenderable, type KeyEvent, type PasteEvent } from '@opentui/core'
import { useEffect, useRef, useState } from 'react'

import { useTerms } from '../../client/scope.ts'
import { msg, notify } from '../../client/store.ts'
import type { Client, Terminal } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type WorkspaceId } from '../../protocol.ts'
import { typed } from '../../term-control.ts'
import { termName, tmuxAttach, tmuxNew } from '../../tmux.ts'
import { run } from '../nav.ts'
import { type Nav } from './use-nav.ts'

export const LEAVE = 'ctrl+]'
const CHROME = 4 // its bar, two rules and the hint
// the app here, or another TUI, is another window
const ME = `${hostname().replace(/\..*/, '')} (TUI ${process.pid})`
const SLOW_MS = 300 // a host that has not answered yet: said, with the way out
const RETRY_MS = 1000,
  RETRY_MAX_MS = 15_000
type Place = { host: string; ws: WorkspaceId; dir: string }
export type PaneAt = Place & { n: number; fresh: boolean } // fresh: started if it is not there
type Size = { cols: number; rows: number }

// The terminal pane: one of the open chat's workspace's terminals over the whole screen, drawn by OpenTUI's own emulator.
// Every key is the terminal's but LEAVE; left, it runs on. LEAVE in the chat: the next one.
export function useTermPane(m: { client: Client; cur: Nav['cur']; cols: number; lines: number }) {
  const { client, cur } = m
  const size: Size = { cols: m.cols, rows: Math.max(1, m.lines - CHROME) }
  const [at, setAt] = useState<PaneAt | null>(null)
  const atRef = useRef(at)
  const go = (x: PaneAt | null) => setAt((atRef.current = x))
  const list = useTerms(at?.host, at?.ws, !!at)
  const last = useRef(new Map<string, number>()) // the one shown last, by workspace
  const place = (): Place | null =>
    cur ? { host: cur.host.name, ws: cur.session.workspace.id, dir: cur.session.workspace.dir } : null
  const read = async (p: Place) =>
    (await client.call(p.host, 'host.terms', {})).terms.filter((x) => x.workspace === p.ws).map((x) => x.n)
  const show = (p: Place, n: number, fresh: boolean) => {
    last.current.set(`${p.host}/${p.ws}`, n)
    go({ ...p, n, fresh })
  }
  // Asked for, its list not read yet: what is typed meanwhile is the terminal's, not the composer's. LEAVE drops it.
  const opening = useRef<object | null>(null)
  // how: last, the one shown last; next, the one after it; new, one more. None there: the first.
  const open = (how: 'last' | 'next' | 'new') => {
    const p = place()
    if (!p) return false
    const mine = (opening.current = {})
    early.current = []
    setTimeout(() => opening.current === mine && notify(t('tui.termOpening')), SLOW_MS)
    return void run(
      read(p)
        .then((ns) => {
          if (opening.current !== mine) return
          const was = last.current.get(`${p.host}/${p.ws}`) ?? 0
          if (how === 'new' || !ns.length) {
            let n = 1
            while (ns.includes(n)) n++
            return show(p, n, true)
          }
          show(p, (how === 'last' && ns.includes(was) ? was : ns.find((n) => n > was)) ?? ns[0]!, false)
        })
        .finally(() => opening.current === mine && (opening.current = null)),
    )
  }

  const vt = useRef<EmbeddedTerminalRenderable | null>(null)
  const term = useRef<Terminal | null>(null)
  const early = useRef<({ k: KeyEvent } | { paste: PasteEvent })[]>([]) // typed before the terminal's first screen
  const ready = useRef(false) // it came: the emulator knows the program's modes
  const box = useRef(size) // the room it has
  box.current = size
  // tmux's size: another window may have set it (by)
  const [real, setReal] = useState<(Size & { by: string }) | null>(null)
  const realRef = useRef(real)
  const is = (x: typeof real) => setReal((realRef.current = x))
  const ours = () => {
    const x = realRef.current
    return !x || (x.by === ME && x.cols === box.current.cols && x.rows === box.current.rows)
  }
  const asked = useRef('') // the size last asked for
  const claim = () => {
    if (!term.current) return
    const { cols, rows } = box.current
    asked.current = `${cols}x${rows}`
    is(null)
    term.current.resize(cols, rows)
  }
  // a resize here: ours unless another window holds it
  useEffect(() => void (realRef.current && realRef.current.by !== ME ? 0 : claim()), [size.cols, size.rows])
  const id = at && `${at.host}/${at.ws}/${at.n}`
  useEffect(() => {
    if (!at) return
    let gone = false,
      opened = false,
      tries = 0,
      waiting = false,
      timer: ReturnType<typeof setTimeout> | undefined
    const fresh = tmuxNew(termName(at.ws, at.n), at.dir),
      back = tmuxAttach(fresh)!
    const say = (s: string, color = 2) =>
      vt.current?.write(`\r\n\x1b[${color}m${s.replaceAll('\n', '\r\n')}\x1b[0m\r\n`)
    is(null)
    ready.current = false
    const failed = (code: number, why?: string) => {
      if (why) say(why, 31)
      say(`[${t('tab.exited', { code })}]`)
    }
    const start = (argv: string[]) => {
      try {
        term.current = client.terminal!({
          host: at.host,
          argv,
          ...box.current,
          by: ME,
          env: {},
          data: (b) => {
            if (gone) return
            ;((opened = true), (waiting = false), (tries = 0))
            vt.current?.write(b)
            if (ready.current) return
            ready.current = true
            for (const e of early.current.splice(0))
              'k' in e ? vt.current?.handleKeyPress(e.k) : vt.current?.handlePaste(e.paste)
          },
          size: (cols, rows, by) => gone || is({ cols, rows, by }),
          exit: (code, why) => {
            term.current = null
            if (gone) return
            if (code === 0) return go(null)
            if (code !== -1 || !opened) return failed(code, why)
            if (!waiting) ((waiting = true), say(`[${t('tab.reconnecting')}]`))
            timer = setTimeout(() => start(back), Math.min(RETRY_MS * 2 ** tries++, RETRY_MAX_MS))
          },
          room: () => true,
        })
      } catch (e) {
        failed(-1, msg(e)) // no tmux here
      }
      // opened here, or resized while it was away
      const held = realRef.current && realRef.current.by !== ME
      if (!opened || (!held && asked.current !== `${box.current.cols}x${box.current.rows}`)) claim()
    }
    start(at.fresh ? fresh : back)
    return () => {
      gone = true
      clearTimeout(timer)
      term.current?.close()
      term.current = null
      ready.current = false
      early.current = []
    }
  }, [id])

  return {
    at,
    list,
    size: real ?? size, // it is drawn at
    room: size,
    by: real && real.by !== ME ? real.by : '',
    open,
    // asked for or left, not rendered yet
    stale: () => atRef.current !== at,
    // A key while the pane shows or opens: LEAVE leaves it, any other goes on to the emulator (focused), or waits for it.
    // true: taken; undefined: no pane.
    key(name: string, k: KeyEvent) {
      if (!atRef.current && !opening.current) return undefined
      if (name === LEAVE || (name === 'ctrl+c' && !atRef.current))
        return ((opening.current = null), (early.current = []), go(null), true)
      return hold({ k })
    },
    paste: (e: PasteEvent) => (atRef.current || opening.current ? hold({ paste: e }) : undefined),
    onData(b: Uint8Array, from: 'input' | 'response') {
      if (from === 'response') return // tmux answered the program already
      const s = new TextDecoder().decode(b)
      if (typed(s) && !ours()) claim()
      term.current?.input(s)
    },
    ref(x: EmbeddedTerminalRenderable | null) {
      vt.current = x
      x?.focus()
    },
  }
  function hold(e: { k: KeyEvent } | { paste: PasteEvent }) {
    if (ready.current) return false
    early.current.push(e)
    return true
  }
}
export type TermPane = ReturnType<typeof useTermPane>

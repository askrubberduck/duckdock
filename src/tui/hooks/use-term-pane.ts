import { hostname } from 'node:os'

import { type EmbeddedTerminalRenderable, type KeyEvent, type PasteEvent } from '@opentui/core'
import { useEffect, useRef, useState } from 'react'

import { nativeArgv, nativeEnded } from '../../client/agents/native.ts'
import { notify, clear, run } from '../../client/notices.ts'
import { reattach } from '../../client/reattach.ts'
import { pickTerm, useTerms } from '../../client/scope.ts'
import { shellPane } from '../../client/spaces.ts'
import { msg, seeCall } from '../../client/store.ts'
import type { Client, Terminal } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { typed } from '../../lib/term-control.ts'
import { termName, tmuxAttach, tmuxNew } from '../../lib/tmux.ts'
import { type SessionId, type WorkspaceId } from '../../protocol.ts'
import { type Nav } from './use-nav.ts'

const LEAVE = 'ctrl+]'
const CHROME = 4 // its bar, two rules and the hint
// the app here is another window; another TUI here is told apart by its size alone
const ME = `${hostname().replace(/\..*/, '')} (TUI)`
const SLOW_MS = 300 // a host that has not answered yet: said, with the way out
type Place = { host: string; ws?: WorkspaceId; dir?: string } // no ws: the host itself, in the home folder
// fresh: started if it is not there
// space: it was opened from its space (/terminals): the names of the terminals there, its place, and LEAVE's way back
type Mates = { names: string[]; at: number; back: () => void }
type Shell = Place & { n: number; fresh: boolean; space?: Mates; native?: undefined }
// a chat's agent in its own TUI; ended: its exit, -1 as it is left or cannot open
type Native = {
  host: string
  ws?: undefined
  n?: undefined
  space?: undefined
  native: { id: SessionId; argv: string[]; ended: (code: number) => void }
}
export type PaneAt = Shell | Native
export const paneId = (at: PaneAt) => `${at.host}/${at.native?.id ?? `${at.ws ?? ''}/${at.n}`}`
type Size = { cols: number; rows: number }

// The terminal pane: one of the open chat's workspace's terminals, one of a host's own, or the chat's agent's own TUI, over the
// whole screen, drawn by OpenTUI's own emulator. Every key is the terminal's but LEAVE; left, a terminal runs on, and the agent's TUI ends
// (its chat taken back). LEAVE in the chat: the next one.
export function useTermPane(m: { call: Client['call']; client: Client; cur: Nav['cur']; cols: number; lines: number }) {
  const { call, client, cur } = m
  const size: Size = { cols: m.cols, rows: Math.max(1, m.lines - CHROME) }
  const [at, setAt] = useState<PaneAt | null>(null)
  const atRef = useRef(at)
  const go = (x: PaneAt | null) => setAt((atRef.current = x))
  const list = useTerms(at?.host, at?.ws, !!at && !at.native)
  const last = useRef(new Map<string, number>()) // the one shown last, by workspace
  const place = (): Place | null =>
    cur ? { host: cur.host.name, ws: cur.session.workspace.id, dir: cur.session.workspace.dir } : null
  const read = async (p: Place) =>
    (await client.call(p.host, 'host.terms', {})).terms.filter((x) => x.workspace === p.ws).map((x) => x.n)
  const show = (p: Place, n: number, fresh: boolean, space?: Mates) => {
    last.current.set(`${p.host}/${p.ws}`, n)
    go({ ...p, n, fresh, space })
  }
  // Asked for, its list not read yet: what is typed meanwhile is the terminal's, not the composer's. LEAVE drops it.
  const opening = useRef<object | null>(null)
  const soon = (f: (dropped: () => boolean) => Promise<void>) => {
    const mine = (opening.current = {})
    early.current = []
    setTimeout(() => opening.current === mine && notify(t('tui.termOpening')), SLOW_MS)
    return f(() => opening.current !== mine).finally(() => opening.current === mine && (opening.current = null))
  }
  // how: last, the one shown last; next, the one after it; new, one more. None there: the first.
  const openAt = (p: Place, how: 'last' | 'next' | 'new') =>
    void run(
      soon(async (dropped) => {
        const ns = await read(p)
        if (dropped()) return
        const was = last.current.get(`${p.host}/${p.ws}`) ?? 0
        if (how === 'new' || !ns.length) {
          return show(
            p,
            pickTerm(p.host, p.ws, (n) => ns.includes(n)),
            true,
          )
        }
        show(p, (how === 'last' && ns.includes(was) ? was : ns.find((n) => n > was)) ?? ns[0]!, false)
      }),
    )
  const open = (how: 'last' | 'next' | 'new') => {
    const p = place()
    return p ? openAt(p, how) : false
  }
  // One at a time, an end too: a reclaim under way would undo the next one's release.
  const line = useRef<Promise<unknown>>(Promise.resolve())
  const inLine = <T>(f: () => Promise<T>) => {
    const p = line.current.then(f)
    line.current = p.catch(() => {})
    return p
  }
  async function native() {
    if (!cur) return
    const host = cur.host.name,
      s = cur.session
    const end = async (code: number) => {
      const gone = await nativeEnded(call, host, s.id, code)
      if (!gone) notify(t('tui.nativeDetached', { id: s.id }))
    }
    await soon((dropped) =>
      inLine(async () => {
        if (dropped()) return
        const argv = await nativeArgv(call, host, s, () => !dropped())
        if (!argv || dropped()) return end(-1) // left: none that runs elsewhere takes the chat back
        const cause = `native:${host}/${s.id}`
        clear(cause)
        go({
          host,
          native: {
            id: s.id,
            argv,
            ended: (code) => void inLine(() => end(code)).catch((e: unknown) => notify(e, 'error', { cause })),
          },
        })
      }),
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
  const claim = () => {
    if (!term.current) return
    const { cols, rows } = box.current
    is(null)
    term.current.resize(cols, rows)
  }
  // a resize here: ours unless another window holds it
  useEffect(() => void (realRef.current && realRef.current.by !== ME ? 0 : claim()), [size.cols, size.rows])
  const id = at && paneId(at)
  const [over, setOver] = useState(false) // its program ended, its last screen stays
  useEffect(() => {
    if (!at) return
    let gone = false,
      told = false
    const fresh = at.native ? at.native.argv : tmuxNew(termName(at.ws, at.n), at.dir),
      back = tmuxAttach(fresh)!
    const say = (s: string, color = 2) =>
      vt.current?.write(`\r\n\x1b[${color}m${s.replaceAll('\n', '\r\n')}\x1b[0m\r\n`)
    const re = reattach(() => say(`[${t('tab.reconnecting')}]`))
    is(null)
    ready.current = false
    setOver(false)
    const ends = (code: number) => {
      told = true
      at.native?.ended(code)
    }
    const failed = (code: number, why?: string) => {
      ends(code)
      setOver(true)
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
            re.data()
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
            if (code === 0) return (ends(0), go(null))
            if (code !== -1 || !re.again(() => start(back))) return failed(code, why)
          },
          // what is drawn for tmux's size waits till the emulator has it
          room: () => {
            const x = realRef.current
            return gone || !vt.current || !x || (vt.current.width === x.cols && vt.current.height === x.rows)
          },
        })
      } catch (e) {
        failed(-1, msg(e)) // no tmux here
      }
    }
    start(at.native || at.fresh ? fresh : back)
    return () => {
      gone = true
      if (!told) at.native?.ended(-1)
      re.stop()
      term.current?.close()
      term.current = null
      ready.current = false
      early.current = []
    }
  }, [id])

  // its program's call (client/attention.ts) is seen as it shows
  const row = at && !at.native ? list?.find((x) => x.n === at.n) : undefined,
    shown = row && shellPane(at!.host, row),
    called = row?.call?.at
  useEffect(() => void (shown && called && seeCall(shown, called)), [shown, called])

  return {
    at,
    soon,
    shown,
    over,
    native,
    list,
    size: real ?? size, // it is drawn at
    room: size,
    by: real && real.by !== ME ? real.by : '',
    open,
    // a host's own terminal: n, or a new one
    openHost: (host: string, n?: number) => (n === undefined ? openAt({ host }, 'new') : show({ host }, n, false)),
    openIn: (p: Place, n: number, space: Mates) => show(p, n, false, space),
    // asked for or left, not rendered yet
    stale: () => atRef.current !== at,
    // A key while the pane shows or opens: LEAVE leaves it, any other goes on to the emulator (focused), or waits for it.
    // true: taken; undefined: no pane.
    key(name: string, k: KeyEvent) {
      if (!atRef.current && !opening.current) return undefined
      if (name === LEAVE || (name === 'ctrl+c' && !atRef.current)) {
        const was = atRef.current,
          nat = was?.native
        opening.current = null
        early.current = []
        go(null)
        if (was && !nat) was.space?.back()
        if (was && nat) void run(inLine(() => call(was.host, 'session.reclaim', { session: nat.id })))
        return true
      }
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

/** @jsxImportSource react */
// One xterm per terminal tab, wired to a serve PTY. Stays mounted (hidden) while another tab shows.
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { useEffect, useRef, useState } from 'react'

import { notify } from '../client/store.ts'
import { tmuxAttach } from '../client/tmux.ts'
import type { createWsClient, Pty } from '../client/ws.ts'
import { t } from '../i18n/index.ts'
import { isKind } from '../protocol.ts'
import { MAC } from './keys.ts'
import { usePhone } from './phone.tsx'
import { prefs } from './prefs.ts'

// serve has no pause op, so output is never dropped; pending bytes are only watched.
// ponytail: no backpressure; a flood past 16 MB in xterm's queue just logs. Add pty.pause in wire.ts if it bites.
const CEILING = 16 << 20
const RETRY_MS = 1000 // a reattaching terminal's try while serve's socket is down

// xterm wants color values: the tokens are plain hex per scheme, so read the current ones. An opaque selection
// color is made translucent by xterm itself.
const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
function theme() {
  const v = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim()
  return {
    background: v('--bg'),
    foreground: v('--fg'),
    cursor: v('--fg'),
    cursorAccent: v('--bg'),
    selectionBackground: v('--accent'),
    ...Object.fromEntries(
      ANSI.flatMap((c, i) => [
        [c, v(`--ansi-${i}`)],
        [`bright${c[0]!.toUpperCase()}${c.slice(1)}`, v(`--ansi-${i + 8}`)],
      ]),
    ),
  }
}
const DARK = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
// A phone's key row (no Esc, Tab, Ctrl or arrows on its keyboard): what each sends; an arrow as the app asked (DECCKM).
type Send = string | ((app: boolean) => string) // "": Ctrl, held for the next key
const arrow = (c: string) => (app: boolean) => `\x1b${app ? 'O' : '['}${c}`
const KEYS: [string, Send][] = [
  ['Esc', '\x1b'],
  ['Tab', '\t'],
  ['Ctrl', ''],
  ['↑', arrow('A')],
  ['↓', arrow('B')],
  ['←', arrow('D')],
  ['→', arrow('C')],
  ['|', '|'],
  ['~', '~'],
]
// Ctrl held for the next key typed: a letter (or @[\\]^_) as its control code
export const ctrled = (d: string) =>
  d.length === 1 && /[@-_a-z]/i.test(d) ? String.fromCharCode(d.toUpperCase().charCodeAt(0) & 31) : d

// onSettle: once the output goes quiet for a second after an Enter typed (a command likely done). onText: the output as
// text, as it comes (Prepare server reads its step marks).
export function Term({
  client,
  host,
  argv,
  relay,
  active,
  onExit,
  onSettle,
  onText,
  keys,
}: {
  client: ReturnType<typeof createWsClient>
  host: string
  argv: string[]
  relay?: boolean
  active: boolean
  onExit: (code: number) => void
  onSettle?: () => void
  onText?: (s: string) => void
  keys?: { current: ((d: string) => void) | null } // set to the session's input, for a caller's own keys (^C)
}) {
  const el = useRef<HTMLDivElement>(null)
  const back = tmuxAttach(argv)
  const ref = useRef<{ term: Terminal; fit: FitAddon } | null>(null)
  const pty = useRef<Pty | null>(null)
  const exit = useRef(onExit)
  exit.current = onExit
  const settle = useRef(onSettle)
  settle.current = onSettle
  const text = useRef(onText)
  text.current = onText
  const { fontSize, fontFamily, scrollback, theme: scheme } = prefs()
  const phone = usePhone()
  const [ctrl, setCtrl] = useState(false)
  const ctrlOn = useRef(ctrl)
  ctrlOn.current = ctrl

  useEffect(() => {
    const term = new Terminal({ fontFamily, fontSize, scrollback, cursorBlink: true, theme: theme() })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el.current!)
    fit.fit()
    ref.current = { term, fit }
    let disposed = false
    let pending = 0
    let warned = false
    let armed = false,
      quiet: ReturnType<typeof setTimeout> | undefined
    const wait = () => (clearTimeout(quiet), (quiet = setTimeout(() => ((armed = false), settle.current?.()), 1000)))
    const dec = new TextDecoder()
    const onData = (b: Uint8Array) => {
      if (armed) wait()
      text.current?.(dec.decode(b, { stream: true }))
      pending += b.length
      if (pending > CEILING && !warned)
        ((warned = true), console.warn(`terminal ${argv.join(' ')}: ${pending} bytes pending`))
      term.write(b, () => (pending -= b.length))
    }
    // A duckdock tmux terminal cut off with serve's socket attaches again once it is back: tmux kept its session.
    let waiting = false
    const again = () => {
      if (disposed || !back) return false
      if (!waiting) ((waiting = true), term.write(`\r\n\x1b[2m[${t('tab.reconnecting')}]\x1b[0m\r\n`))
      setTimeout(() => open(back), RETRY_MS)
      return true
    }
    const onPtyExit = (code: number, reason?: 'overflow' | 'offline') => {
      pty.current = null
      if (keys) keys.current = null
      if (reason === 'offline' && again()) return
      if (!disposed && reason === 'overflow') term.write(`\r\n\x1b[31m[${t('tab.overflow')}]\x1b[0m\r\n`)
      else if (!disposed) term.write(`\r\n\x1b[2m[${t('tab.exited', { code })}]\x1b[0m\r\n`)
      exit.current(code)
    }
    const open = (a: string[]) =>
      !disposed
      && void client.openPty(host, a, term.cols, term.rows, onData, onPtyExit, relay).then(
        (p) =>
          disposed ? p.close() : ((waiting = false), (pty.current = p), keys && (keys.current = (d) => p.write(d))),
        (e) =>
          (isKind(e, 'disconnected') && again())
          || onPtyExit((disposed || term.write(`\x1b[31m${e?.message ?? e}\x1b[0m\r\n`), -1)), // a closed tab's exit too
      )
    open(argv)
    const copy = () => {
      if (!navigator.clipboard) document.execCommand('copy') // xterm's copy listener fills it
      else
        navigator.clipboard.writeText(term.getSelection()).catch((err) => notify(String(err?.message ?? err), 'error'))
    }
    // A left-button selection made here copies itself on mouseup, even released outside (user activation for WebKit);
    // a click that leaves a stale selection unchanged copies nothing. mousedown focuses: xterm preventDefaults it.
    // ⌘C (Ctrl+Shift+C off Mac) copies too: WebKit's own Copy never sees xterm's selection. It never reaches
    // the PTY (Ctrl+C stays ^C). Paste stays native: ⌘V / Ctrl+Shift+V fire a paste event xterm takes.
    const box = el.current!
    let down = false,
      changed = false
    const onDown = (e: MouseEvent) => (term.focus(), (down = e.button === 0), (changed = false))
    const onUp = (e: MouseEvent) => (e.button === 0 && down && changed && term.hasSelection() && copy(), (down = false))
    box.addEventListener('mousedown', onDown)
    window.addEventListener('mouseup', onUp)
    term.attachCustomKeyEventHandler((e) => {
      if (
        !(e.code === 'KeyC' || e.key.toLowerCase() === 'c')
        || e.altKey
        || !(MAC ? e.metaKey && !e.ctrlKey && !e.shiftKey : e.ctrlKey && e.shiftKey && !e.metaKey)
      )
        return true
      if (e.type === 'keydown' && term.hasSelection()) copy()
      e.preventDefault()
      return false
    })
    const subs = [
      term.onSelectionChange(() => (changed = true)),
      term.onData(
        (d) => (
          ctrlOn.current && !d.startsWith('\x1b') && ((d = ctrled(d)), setCtrl(false)),
          pty.current?.write(d),
          settle.current && d.includes('\r') && ((armed = true), wait())
        ),
      ),
      term.onResize(({ cols, rows }) => pty.current?.resize(cols, rows)),
    ]
    const ro = new ResizeObserver(() => el.current?.offsetWidth && fit.fit())
    ro.observe(el.current!)
    return () => {
      disposed = true
      clearTimeout(quiet)
      ro.disconnect()
      box.removeEventListener('mousedown', onDown)
      window.removeEventListener('mouseup', onUp)
      subs.forEach((s) => s.dispose())
      pty.current?.close()
      if (keys) keys.current = null
      term.dispose()
    }
  }, [])

  useEffect(() => {
    if (!ref.current) return
    Object.assign(ref.current.term.options, { fontSize, fontFamily, scrollback })
    if (active) ref.current.fit.fit()
  }, [fontSize, fontFamily, scrollback])

  useEffect(() => {
    const on = () => ref.current && (ref.current.term.options.theme = theme())
    on()
    DARK?.addEventListener('change', on)
    return () => DARK?.removeEventListener('change', on)
  }, [scheme])

  useEffect(() => {
    if (!active || !ref.current) return
    ref.current.fit.fit()
    ref.current.term.focus()
  }, [active])

  const press = (send: Send) => {
    const term = ref.current?.term
    if (!term) return
    if (!send) setCtrl(!ctrl)
    else term.input(typeof send === 'string' ? send : send(term.modes.applicationCursorKeysMode))
    term.focus()
  }
  return (
    <>
      <div
        className="term"
        ref={el}
        style={{ display: active ? 'block' : 'none' }}
      />
      {/* mousedown kept: the terminal keeps the focus, the keyboard stays up */}
      {phone && active && (
        <div
          className="term-keys"
          onMouseDown={(e) => e.preventDefault()}
        >
          {KEYS.map(([label, send]) => (
            <button
              key={label}
              className="sm"
              aria-pressed={label === 'Ctrl' ? ctrl : undefined}
              onClick={() => press(send)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </>
  )
}

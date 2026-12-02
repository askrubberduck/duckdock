/** @jsxImportSource react */
// One xterm per terminal tab, wired to a serve PTY. Stays mounted (hidden) while another tab shows.
import { FitAddon } from '@xterm/addon-fit'
import { type ITerminalInitOnlyOptions, type ITerminalOptions, Terminal } from '@xterm/xterm'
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
function theme(bg = '--bg') {
  const v = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim()
  return {
    background: v(bg),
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

// An xterm in box, with the terminal's look and its copy. A left-button selection made here copies itself on mouseup,
// even released outside (user activation for WebKit); a click that leaves a stale selection unchanged copies nothing.
// mousedown focuses: xterm preventDefaults it. ⌘C (Ctrl+Shift+C off Mac) copies too: WebKit's own Copy never sees
// xterm's selection. It never reaches the PTY (Ctrl+C stays ^C). Paste stays native: ⌘V / Ctrl+Shift+V fire a paste
// event xterm takes.
// readOnly: keys other than copy pass by xterm (Esc, Tab, ⌘Enter keep working in a dialog); xterm would cancel them.
function mount(box: HTMLElement, o: ITerminalOptions & ITerminalInitOnlyOptions, bg?: string, readOnly = false) {
  const term = new Terminal({ ...o, theme: theme(bg) })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.open(box)
  const copy = () => {
    if (!navigator.clipboard) document.execCommand('copy') // xterm's copy listener fills it
    else navigator.clipboard.writeText(term.getSelection()).catch((err) => notify(String(err?.message ?? err), 'error'))
  }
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
      return !readOnly
    if (e.type === 'keydown' && term.hasSelection()) copy()
    e.preventDefault()
    return false
  })
  const sel = term.onSelectionChange(() => (changed = true))
  const unmount = () => {
    box.removeEventListener('mousedown', onDown)
    window.removeEventListener('mouseup', onUp)
    sel.dispose()
    term.dispose()
  }
  return { term, fit, unmount }
}

// http(s) URLs in a line, without the punctuation that ends a sentence.
const LINK = /https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}]/g
const HIDE_CURSOR = '\x1b[?25l'

// Where text goes on from shown: a longer text that starts with it (a live log), or a tail cut at its start (the
// dock's 200 KB, a task's 16 KB) that starts with shown's end. -1: anything else, written anew.
function joined(shown: string, text: string) {
  if (text.startsWith(shown)) return shown.length
  const head = text.slice(0, Math.min(64, text.indexOf('\n') + 1)) // its first line: whole in shown too
  for (let p = shown.indexOf(head); p >= 0 && head; p = shown.indexOf(head, p + 1))
    if (text.startsWith(shown.slice(p))) return shown.length - p // the first is the longest overlap
  return -1
}
const SCROLLBACK = 10_000 // a log's lines kept to scroll back to: an apt or cargo install passes xterm's 1000

// A URL wrapped over rows (isWrapped) is one string: the logical line's rows joined at full width, so a string index
// maps to a cell. ponytail: a wide character (CJK, emoji) before a URL shifts its hit area left; map by cell width if
// it shows.
function linksAt(term: Terminal, y: number, open: (url: string) => void) {
  const b = term.buffer.active,
    cols = term.cols
  let top = y - 1
  while (top > 0 && b.getLine(top)?.isWrapped) top--
  let text = ''
  for (let row = top; row === top || b.getLine(row)?.isWrapped; row++)
    text += b.getLine(row)?.translateToString(false) ?? ''
  const cell = (i: number) => ({ x: (i % cols) + 1, y: top + Math.floor(i / cols) + 1 })
  return [...text.trimEnd().matchAll(LINK)]
    .map((x) => ({
      text: x[0],
      range: { start: cell(x.index), end: cell(x.index + x[0].length - 1) },
      activate: () => open(x[0]),
    }))
    .filter((l) => l.range.start.y <= y && l.range.end.y >= y)
}

// A process's output in the terminal's own look (font, colours, copy), read only: install, kit, view, script and task
// logs. Only what follows the shown text is written (joined); any other text is written anew.
// rows: the most it grows to; a short log stays short. onLink: its URLs open so (the dock's: through their host).
export function LogView({ text, rows = 16, onLink }: { text: string; rows?: number; onLink?: (url: string) => void }) {
  const el = useRef<HTMLDivElement>(null)
  const ref = useRef<{ term: Terminal; fit: FitAddon; shown: string } | null>(null)
  const link = useRef(onLink)
  link.current = onLink
  const { fontSize, fontFamily, theme: scheme } = prefs()
  // Its width the box's, its height its lines' up to rows.
  const size = () => {
    const r = ref.current
    const cols = r?.fit.proposeDimensions()?.cols
    if (!r || !cols) return
    const b = r.term.buffer.active,
      lines = b.baseY + b.cursorY + (b.cursorX ? 1 : 0) // written so far; a closing newline adds none
    r.term.resize(cols, Math.max(1, Math.min(rows, lines)))
  }
  useEffect(() => {
    const m = mount(
      el.current!,
      { fontFamily, fontSize, rows: 1, scrollback: SCROLLBACK, disableStdin: true, convertEol: true },
      '--surface-1',
      true,
    )
    ref.current = { term: m.term, fit: m.fit, shown: '' }
    m.term.write(HIDE_CURSOR)
    const links = m.term.registerLinkProvider({
      provideLinks: (y, done) => {
        const on = link.current
        done(on ? linksAt(m.term, y, on) : undefined)
      },
    })
    const ro = new ResizeObserver(() => el.current?.offsetWidth && size())
    ro.observe(el.current!)
    // Opened hidden (a closed <details>): xterm measures its cell once shown, then renders; size it then.
    const shown = m.term.onRender(() => m.term.cols !== m.fit.proposeDimensions()?.cols && size())
    return () => void (ro.disconnect(), shown.dispose(), links.dispose(), m.unmount(), (ref.current = null))
  }, [])
  useEffect(() => {
    const r = ref.current
    if (!r) return
    const at = joined(r.shown, text)
    if (at < 0) (r.term.reset(), r.term.write(HIDE_CURSOR))
    r.term.write(at < 0 ? text : text.slice(at), size)
    r.shown = text
  }, [text])
  useEffect(() => {
    if (ref.current) (Object.assign(ref.current.term.options, { fontSize, fontFamily }), size())
  }, [fontSize, fontFamily])
  useEffect(() => {
    const on = () => ref.current && (ref.current.term.options.theme = theme('--surface-1'))
    on()
    DARK?.addEventListener('change', on)
    return () => DARK?.removeEventListener('change', on)
  }, [scheme])
  return (
    <div
      className="log term-log"
      ref={el}
    />
  )
}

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
    const { term, fit, unmount } = mount(el.current!, { fontFamily, fontSize, scrollback, cursorBlink: true })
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
    const subs = [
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
      subs.forEach((s) => s.dispose())
      pty.current?.close()
      if (keys) keys.current = null
      unmount()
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

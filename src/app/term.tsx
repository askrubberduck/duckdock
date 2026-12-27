/** @jsxImportSource react */
// One xterm per terminal tab, wired to a serve PTY. Stays mounted (hidden) while another tab shows.
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { type ITerminalInitOnlyOptions, type ITerminalOptions, Terminal } from '@xterm/xterm'
import { useEffect, useRef, useState } from 'react'

import { notify } from '../client/notices.ts'
import { reattach } from '../client/reattach.ts'
import type { Pty } from '../client/ws.ts'
import { t } from '../i18n/index.ts'
import { isKind } from '../protocol.ts'
import { typed } from '../term-control.ts'
import { tmuxAttach } from '../tmux.ts'
import type { WsClient } from './app-types.ts'
import { MAC } from './keys.ts'
import { usePhone } from './phone.tsx'
import { prefs } from './prefs.ts'
import { underKeyboard } from './term-keyboard.ts'
import { panelText, TermPanel } from './term-panel.tsx'
import { touchScroll } from './term-touch.ts'
import { Icon } from './ui/icons.tsx'
import { IconButton } from './ui/ui.tsx'

// serve has no pause op, so output is never dropped; pending bytes are only watched.
// ponytail: no backpressure; a flood past 16 MB in xterm's queue just logs. Add pty.pause in wire.ts if it bites.
const CEILING = 16 << 20

// xterm wants color values: the tokens are plain hex per scheme, so read the current ones. An opaque selection
// color is made translucent by xterm itself.
const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
function theme(box: HTMLElement) {
  const bg = getComputedStyle(box).getPropertyValue('--term-bg').trim()
  const v = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim()
  return {
    background: bg,
    foreground: v('--fg'),
    cursor: v('--fg'),
    cursorAccent: bg,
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
type Send = string | ((app: boolean) => string) | null // "": Ctrl, held for the next key; null: the clipboard's text
const arrow = (c: string) => (app: boolean) => `\x1b${app ? 'O' : '['}${c}`
const KEYS: [string, Send][] = [
  ['Esc', '\x1b'],
  ['Tab', '\t'],
  ['⇧Tab', '\x1b[Z'],
  ['Ctrl', ''],
  ['^C', '\x03'],
  ['↑', arrow('A')],
  ['↓', arrow('B')],
  ['←', arrow('D')],
  ['→', arrow('C')],
  ['', null],
  ['|', '|'],
  ['~', '~'],
]
const ENTER_AFTER = 300 // ms: a program may take an Enter right behind a paste as one of its lines
// Ctrl held for the next key typed: a letter (or @[\\]^_) as its control code, an arrow in xterm's form with Ctrl
export const ctrled = (d: string) =>
  d.length === 1 && /[@-_a-z]/i.test(d)
    ? String.fromCharCode(d.toUpperCase().charCodeAt(0) & 31)
    : // oxlint-disable-next-line no-control-regex -- the arrows' own escapes
      d.replace(/^\x1b[O[]([A-D])$/, '\x1b[1;5$1')

// An xterm in box, with the terminal's look and its copy. A left-button selection made here copies itself on mouseup,
// even released outside (user activation for WebKit); a click that leaves a stale selection unchanged copies nothing.
// mousedown focuses: xterm preventDefaults it. ⌘C (Ctrl+Shift+C off Mac) copies too: WebKit's own Copy never sees
// xterm's selection. It never reaches the PTY (Ctrl+C stays ^C). Paste stays native: ⌘V / Ctrl+Shift+V fire a paste
// event xterm takes.
// readOnly: keys other than copy pass by xterm (Esc, Tab, ⌘Enter keep working in a dialog); xterm would cancel them.
// find: ⌘F (Ctrl+Shift+F off Mac).
function mount(box: HTMLElement, o: ITerminalOptions & ITerminalInitOnlyOptions, readOnly = false, find?: () => void) {
  // proposed API: the search's marks and the character widths. Contrast: a program picks its colours for a dark
  // background, and ours may be light; WCAG AA's ratio.
  const term = new Terminal({ ...o, theme: theme(box), allowProposedApi: true, minimumContrastRatio: 4.5 })
  // Most emoji take two columns, as programs and tmux count them; xterm's own table (Unicode 6) gives them one.
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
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
    if (find && e.code === 'KeyF' && !e.altKey && (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && e.shiftKey)) {
      if (e.type === 'keydown') find()
      e.preventDefault()
      return false
    }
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

// A program's questions to its terminal (what are you, where is the cursor, which colours) reach this window too, and
// tmux has answered them: a second answer from here would be typed into the program.
function tmuxAnswers(term: Terminal) {
  const p = term.parser,
    done = () => true
  const asks = (params: (number | number[])[]) => params[0] === 5 || params[0] === 6
  return [
    p.registerCsiHandler({ final: 'c' }, done),
    p.registerCsiHandler({ prefix: '>', final: 'c' }, done),
    p.registerCsiHandler({ prefix: '=', final: 'c' }, done),
    p.registerCsiHandler({ prefix: '>', final: 'q' }, done),
    p.registerCsiHandler({ final: 'n' }, asks),
    p.registerCsiHandler({ prefix: '?', final: 'n' }, done),
    p.registerCsiHandler({ intermediates: '$', final: 'p' }, done),
    p.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, done),
    p.registerCsiHandler({ final: 't' }, done),
    p.registerDcsHandler({ intermediates: '$', final: 'q' }, done),
    ...[4, 10, 11, 12].map((n) => p.registerOscHandler(n, (d) => d.includes('?'))),
  ]
}

// The search line over a terminal: Enter the next match up, Shift+Enter down, Esc back to the terminal.
function Find({ search, close }: { search: SearchAddon; close: () => void }) {
  const [q, setQ] = useState('')
  const [at, setAt] = useState({ i: -1, n: 0 })
  useEffect(() => {
    const s = search.onDidChangeResults((r) => setAt({ i: r.resultIndex, n: r.resultCount }))
    return () => (s.dispose(), search.clearDecorations())
  }, [])
  const go = (val: string, down: boolean, incremental = false) => {
    const c = getComputedStyle(document.documentElement)
    const v = (n: string) => c.getPropertyValue(n).trim()
    const o = {
      incremental,
      decorations: {
        matchBackground: v('--ansi-8'),
        matchOverviewRuler: v('--ansi-8'),
        activeMatchBackground: v('--ansi-3'),
        activeMatchColorOverviewRuler: v('--ansi-3'),
      },
    }
    if (down) search.findNext(val, o)
    else search.findPrevious(val, o)
  }
  return (
    <div className="term-find">
      <input
        autoFocus
        className="input mono"
        value={q}
        aria-label={t('term.find')}
        placeholder={t('term.find')}
        onChange={(e) => (setQ(e.target.value), go(e.target.value, false, true))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') go(q, e.shiftKey)
          else if (e.key === 'Escape') close()
          else return
          e.preventDefault()
          e.stopPropagation()
        }}
      />
      {q && (
        <span className="muted mono">
          {at.i >= 0 ? t('term.found', { i: at.i + 1, n: at.n }) : t('term.found', { i: 0, n: 0 })}
        </span>
      )}
      <IconButton
        icon="arrowUp"
        label={t('nav.prev')}
        disabled={!q || !at.n}
        onClick={() => go(q, false)}
      />
      <IconButton
        icon="arrowDown"
        label={t('nav.next')}
        disabled={!q || !at.n}
        onClick={() => go(q, true)}
      />
      <IconButton
        icon="x"
        label={t('settings.close')}
        onClick={close}
      />
    </div>
  )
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
    const on = () => ref.current && el.current && (ref.current.term.options.theme = theme(el.current))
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
  client: WsClient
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
  const kept = (n: number) => (back ? Math.max(n, SCROLLBACK) : n)
  const ref = useRef<{ term: Terminal; search: SearchAddon; fit: () => void; claim: () => void } | null>(null)
  const [find, setFind] = useState(false)
  const [other, setOther] = useState<{ by: string; cols: number; rows: number } | null>(null)
  const theirs = useRef(other) // the size another client set, while it holds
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
  // The input panel (phone). Its text stays with the terminal, in memory alone: it may hold a secret.
  const [panel, setPanel] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [live, setLive] = useState(false) // a PTY takes input
  const [whole, setWhole] = useState(false) // bracketed paste is on
  const panelEl = useRef<HTMLDivElement>(null)
  const keysTall = useRef(0) // the key row's height

  useEffect(() => {
    const { term, fit, unmount } = mount(
      el.current!,
      { fontFamily, fontSize, scrollback: kept(scrollback), cursorBlink: true },
      false,
      back && (() => setFind(true)),
    )
    const search = new SearchAddon()
    term.loadAddon(search)
    const finger = touchScroll(term, el.current!)
    const room = underKeyboard(term, fit, el.current!, () =>
      Math.max(0, (panelEl.current?.offsetHeight ?? 0) - keysTall.current),
    )
    const refit = () => {
      const d = room.size()
      if (d && (d.cols !== term.cols || d.rows !== term.rows)) term.resize(d.cols, d.rows)
    }
    refit()
    let asked: [cols: number, rows: number] = [term.cols, term.rows]
    // A duckdock terminal's size is asked for, not taken: another client may hold it (theirs), till typing here claims it.
    const claim = () => {
      const d = room.size()
      if (!d) return
      ;((theirs.current = null), setOther(null), term.resize(d.cols, d.rows))
      asked = [d.cols, d.rows]
      pty.current?.resize(d.cols, d.rows)
    }
    // Whose size it is, not told yet (it opens): nothing is asked for.
    let known = false
    const fitNow = () => {
      if (!back) return refit()
      const d = room.size()
      if (d && known && !theirs.current && (d.cols !== asked[0] || d.rows !== asked[1])) claim()
    }
    ref.current = { term, search, fit: fitNow, claim }
    let disposed = false
    let pending = 0
    let warned = false
    let armed = false,
      quiet: ReturnType<typeof setTimeout> | undefined
    const wait = () => (clearTimeout(quiet), (quiet = setTimeout(() => ((armed = false), settle.current?.()), 1000)))
    const dec = new TextDecoder()
    const re = reattach(() => term.write(`\r\n\x1b[2m[${t('tab.reconnecting')}]\x1b[0m\r\n`))
    const know = () => {
      if (back && !known) ((known = true), fitNow()) // resized while it opened
    }
    const onData = (b: Uint8Array) => {
      know()
      if (armed) wait()
      re.data()
      text.current?.(dec.decode(b, { stream: true }))
      pending += b.length
      if (pending > CEILING && !warned)
        ((warned = true), console.warn(`terminal ${argv.join(' ')}: ${pending} bytes pending`))
      term.write(b, () => (pending -= b.length))
    }
    const again = () => !disposed && !!back && re.again(() => open(back))
    const onPtyExit = (code: number, reason?: 'overflow' | 'offline', why?: string) => {
      pty.current = null
      setLive(false)
      if (keys) keys.current = null
      if ((reason === 'offline' || code === -1) && reason !== 'overflow' && again()) return
      if (!disposed && why) term.write(`\r\n\x1b[31m${why.replaceAll('\n', '\r\n')}\x1b[0m\r\n`)
      if (!disposed && reason === 'overflow') term.write(`\r\n\x1b[31m[${t('tab.overflow')}]\x1b[0m\r\n`)
      else if (!disposed) term.write(`\r\n\x1b[2m[${t('tab.exited', { code })}]\x1b[0m\r\n`)
      exit.current(code)
    }
    const onSize = (cols: number, rows: number, by?: string) => {
      if (disposed) return
      term.resize(cols, rows)
      const x = by === undefined ? null : { by, cols, rows }
      ;((theirs.current = x), setOther(x))
      know()
    }
    const open = (a: string[]) => {
      if (disposed) return
      // another client may hold the size it is drawn at; hidden: the size last asked for
      const d = back && room.size()
      const [cols, rows] = d ? [d.cols, d.rows] : asked
      ;((known = false), (asked = [cols, rows]))
      void client.openPty(host, a, cols, rows, onData, onPtyExit, relay, back && onSize).then(
        (p) => {
          if (disposed) return p.close()
          pty.current = p
          setLive(true)
          if (keys) keys.current = (d) => p.write(d)
        },
        (e) =>
          (isKind(e, 'disconnected') && again())
          || onPtyExit((disposed || term.write(`\x1b[31m${e?.message ?? e}\x1b[0m\r\n`), -1)), // a closed tab's exit too
      )
    }
    open(argv)
    const subs = [
      term.onData((d) => {
        if (finger.sending()) return pty.current?.write(d) // a scroll's: it takes no size and no held Ctrl
        finger.stop()
        if (theirs.current && typed(d)) ref.current?.claim() // typed here: the terminal takes this size
        if (ctrlOn.current) {
          const c = ctrled(d)
          if (c !== d || !d.startsWith('\x1b')) ((d = c), setCtrl(false))
        }
        pty.current?.write(d)
        if (settle.current && d.includes('\r')) ((armed = true), wait())
      }),
      term.onWriteParsed(() => setWhole(term.modes.bracketedPasteMode)),
      ...(back ? tmuxAnswers(term) : [term.onResize(({ cols, rows }) => pty.current?.resize(cols, rows))]),
    ]
    const ro = new ResizeObserver(() => el.current?.offsetWidth && room.changed(() => ref.current?.fit()))
    ro.observe(el.current!)
    return () => {
      disposed = true
      clearTimeout(quiet)
      ro.disconnect()
      subs.forEach((s) => s.dispose())
      finger.dispose()
      room.dispose()
      if (re.waiting && !pty.current) exit.current(-1) // closed between two tries: no PTY says it
      pty.current?.close()
      if (keys) keys.current = null
      unmount()
    }
  }, [])

  useEffect(() => {
    if (!ref.current) return
    Object.assign(ref.current.term.options, { fontSize, fontFamily, scrollback: kept(scrollback) })
    if (active) ref.current.fit()
  }, [fontSize, fontFamily, scrollback])

  useEffect(() => {
    const on = () => ref.current && el.current && (ref.current.term.options.theme = theme(el.current))
    on()
    DARK?.addEventListener('change', on)
    return () => DARK?.removeEventListener('change', on)
  }, [scheme])

  useEffect(() => {
    if (!active || !ref.current) return
    ref.current.fit()
    if (!panelEl.current) ref.current.term.focus() // an open panel took it
  }, [active])

  const press = (send: Send) => {
    const term = ref.current?.term
    if (!term) return
    if (send === null) {
      ;((ctrlOn.current = false), setCtrl(false)) // the text goes as it is
      navigator.clipboard?.readText().then(
        (s) => ref.current?.term.paste(s),
        () => notify(t('term.noPaste'), 'error'),
      ) ?? notify(t('term.noPaste'), 'error') // no clipboard on a page without https
    } else if (!send) setCtrl(!ctrl)
    else term.input(typeof send === 'string' ? send : send(term.modes.applicationCursorKeysMode))
    term.focus()
  }
  const sendPanel = () => {
    const term = ref.current?.term,
      p = pty.current,
      text = draft
    if (!term || !p) return
    ;((ctrlOn.current = false), setCtrl(false), setSending(true), setDraft(''))
    term.paste(panelText(text))
    setTimeout(() => {
      setSending(false)
      if (ref.current && pty.current === p) return term.input('\r')
      setDraft((d) => text + d) // back, before what was written meanwhile
      notify(t('term.noEnter'), 'error')
    }, ENTER_AFTER)
  }
  return (
    <>
      <div
        className="term"
        ref={el}
        style={{ display: active ? 'block' : 'none' }}
      />
      {find && active && ref.current && (
        <Find
          search={ref.current.search}
          close={() => (setFind(false), ref.current?.term.focus())}
        />
      )}
      {other && active && (
        <div className="info-strip">
          <span>{t('term.theirs', { by: other.by, size: `${other.cols} × ${other.rows}` })}</span>
          <button
            className="btn ghost"
            onClick={() => (ref.current?.claim(), ref.current?.term.focus())}
          >
            {t('term.claim')}
          </button>
        </div>
      )}
      {/* mousedown kept: the terminal keeps the focus, the keyboard stays up */}
      {phone && active && !panel && (
        <div
          className="term-keys"
          ref={(e) => void (e && (keysTall.current = e.offsetHeight))}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            className="btn sm"
            aria-label={t('term.panel')}
            onClick={() => setPanel(true)}
          >
            <Icon name="pencil" />
          </button>
          {KEYS.map(([label, send]) => (
            <button
              key={label}
              className="btn sm"
              aria-pressed={label === 'Ctrl' ? ctrl : undefined}
              onClick={() => press(send)}
            >
              {label || t('term.paste')}
            </button>
          ))}
        </div>
      )}
      {phone && active && panel && (
        <TermPanel
          box={panelEl}
          text={draft}
          setText={setDraft}
          live={live}
          whole={whole}
          sending={sending}
          send={sendPanel}
          close={() => (setPanel(false), ref.current?.term.focus())}
        />
      )}
    </>
  )
}

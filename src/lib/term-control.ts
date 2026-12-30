// A client of tmux's control mode (tmux -C): the terminal's raw output, its history and size, without tmux's own screen
// around it. The transport is the caller's: serve's ssh or local tmux, hostd's. No node and no zod here.
//
// tmux answers each command line with %begin … %end blocks and tells the rest as % lines. A block's arguments (time,
// number, flags) close it, so a screen's own text that reads "%end" does not; flags 1 are this client's commands.
import { arg, termOf, tmuxName } from './tmux.ts'

const enc = new TextEncoder(),
  dec = new TextDecoder()

type ControlEvents = {
  // reset: the whole terminal anew (the open's snapshot, one after a pause); else what follows
  data: (b: Uint8Array, reset: boolean) => void
  // the terminal's size and who set it (by, as resize was given it)
  size: (cols: number, rows: number, by: string) => void
  // Once. null: tmux let this client go, and did not say why (the terminal ended elsewhere, or only a detach): ask it.
  // error: it never opened.
  exit: (code: number | null, error?: string) => void
}

// A terminal's lines to scroll back to: an apt or cargo install passes xterm's 1000.
export const SCROLLBACK = 10_000
const CHUNK = 800 // characters of one send-keys: tmux reads a command line whole
// %output's data: octal for a control byte and a backslash, the rest as it is
function unescape(l: Uint8Array) {
  const o = new Uint8Array(l.length)
  let n = 0
  for (let i = 0; i < l.length; i++)
    if (l[i] === 92 && i + 3 < l.length) {
      o[n++] = (l[i + 1]! - 48) * 64 + (l[i + 2]! - 48) * 8 + l[i + 3]! - 48
      i += 3
    } else o[n++] = l[i]!
  return o.subarray(0, n)
}
// What a key press or a paste is as commands: text literally, control bytes by their codes (a newline would end the line).
function keys(name: string, s: string): string[] {
  const out: string[] = []
  // oxlint-disable-next-line no-control-regex -- the split is by control characters
  for (const m of s.matchAll(/[\x00-\x1f\x7f]+|[^\x00-\x1f\x7f]+/g)) {
    const cs = Array.from(m[0])
    const ctl = cs[0]! < ' ' || cs[0] === '\x7f'
    for (let i = 0; i < cs.length; i += CHUNK) {
      const part = cs.slice(i, i + CHUNK)
      out.push(
        ctl
          ? `send-keys -t ${name} -H ${part.map((c) => c.charCodeAt(0).toString(16)).join(' ')}`
          : `send-keys -t ${name} -l -- ${arg(part.join(''))}`,
      )
    }
  }
  return out
}

// What the human typed, not a report of the mouse or the focus.
// oxlint-disable-next-line no-control-regex -- the reports' own escapes
export const typed = (s: string) => !/^\x1b\[(?:[IOM<])/.test(s)

const STATE =
  '#{history_size} #{scroll_region_upper} #{scroll_region_lower} #{pane_height} #{alternate_on} #{cursor_x} #{cursor_y} #{cursor_flag} #{keypad_cursor_flag} #{keypad_flag} #{mouse_standard_flag} #{mouse_button_flag} #{mouse_all_flag} #{mouse_sgr_flag} #{bracket_paste_flag} #{insert_flag} #{wrap_flag}'
// every pane's: tmux tells nothing of one pane alone once it ended
const WATCH = `refresh-client -B ${arg('dd:%*:#{pane_dead},#{pane_dead_status},#{pane_dead_signal},#{window_width},#{window_height},#{@dd_by}')}`
// The escapes that bring a blank terminal to the pane's state.
function snapshot(state: string, history: string[], normal: string[], alt: string[]) {
  const [size, top, bottom, height, on, x, y, cursor, app, pad, std, btn, all, sgr, paste, insert, wrap] =
    state.split(' ')
  const mode = (set: string | undefined, n: string) => (set === '1' ? `\x1b[?${n}h` : '')
  // with no history tmux gives the screen's first line for it
  const body = [...(size === '0' ? [] : history), ...normal].join('\r\n')
  const region =
    top === '0' && Number(bottom) === Number(height) - 1 ? '' : `\x1b[${Number(top) + 1};${Number(bottom) + 1}r`
  return enc.encode(
    `\x1bc${body}`
      + (on === '1' ? `\x1b[?1049h\x1b[H${alt.join('\r\n')}` : '')
      + region
      + `\x1b[0m\x1b[${Number(y) + 1};${Number(x) + 1}H`
      + mode(app, '1')
      + (pad === '1' ? '\x1b=' : '')
      + mode(std, '1000')
      + mode(btn, '1002')
      + mode(all, '1003')
      + mode(sgr, '1006')
      + mode(paste, '2004')
      + (insert === '1' ? '\x1b[4h' : '')
      + (wrap === '0' ? '\x1b[?7l' : '')
      + (cursor === '0' ? '\x1b[?25l' : ''),
  )
}

// argv: the tmuxNew or tmuxAttach it runs. write: to tmux's stdin. size: what it opens the terminal at, unless another
// client's (by) is on it: that one stays till this client asks (resize), or something is typed here first.
export function termControl(
  argv: string[],
  write: (s: string) => void,
  on: ControlEvents,
  size: { cols: number; rows: number; by: string },
) {
  let session = '' // its id
  let at = '' // its pane: a program in it may split the window, and the rest is not ours to draw
  const early: string[] = [] // sent before the pane is known
  let refused = '' // what tmux said as it refused the command it was started with
  let rest = new Uint8Array(0)
  let block: { tag: string; mine: boolean; lines: string[] } | null = null
  // the command lines sent: how many answers each still has coming; a refused command ends its line
  let wait: { left: number; got: string[][]; done: (r: string[][] | null) => void }[] = []
  let live = false // the snapshot went out: what comes after it is new
  let over = false
  let last = ''
  let drew = false // output came since the last nudge
  let late: ReturnType<typeof setTimeout> | undefined // a dead pane whose exit code is not known yet
  const told = (cols: number, rows: number, by: string) => {
    const x = `${cols},${rows},${by}`
    if (x !== last) ((last = x), on.size(cols, rows, by))
  }
  const exit = (code: number | null, error?: string) => {
    if (over) return
    over = true
    clearTimeout(late)
    wait = []
    on.exit(code, error)
  }
  const send = (line: string, left = 1, done: (r: string[][] | null) => void = () => {}) => {
    if (over) return
    wait.push({ left, got: [], done })
    write(`${line}\n`)
  }
  // One line, so nothing the pane prints comes between its parts; done runs as its last answer ends, before the output
  // that follows is read.
  function snap() {
    live = false
    const cap = (o: string) => `capture-pane -p -e -t ${at} ${o}`
    send(
      `display-message -p -t ${at} ${arg(STATE)} ; ${cap(`-J -S -${SCROLLBACK} -E -1`)} ; ${cap('-q -a')} ; ${cap('')}`,
      4,
      (r) => {
        if (!r) return exit(-1, 'tmux: the terminal cannot be read')
        const [state, history, saved, shown] = r as [string[], string[], string[], string[]]
        const alt = state[0]?.split(' ')[4] === '1'
        live = true
        on.data(snapshot(state[0] ?? '', history, alt ? saved : shown, alt ? shown : []), true)
      },
    )
  }
  function answered(ok: boolean, lines: string[]) {
    const w = wait[0]
    if (!w) return
    w.got.push(lines)
    if (ok && --w.left) return
    wait.shift()
    w.done(ok ? w.got : null)
  }
  function line(l: Uint8Array) {
    if (block) {
      const s = dec.decode(l),
        ok = s === `%end ${block.tag}`
      if (!ok && s !== `%error ${block.tag}`) return void block.lines.push(s)
      const b = block
      block = null
      if (b.mine) answered(ok, b.lines)
      else if (!ok) refused = b.lines.join('\n')
      return
    }
    const head = dec.decode(l.subarray(0, 64))
    if (head.startsWith('%output ') || head.startsWith('%extended-output ')) {
      drew = true
      if (!live || head.split(' ', 2)[1] !== at) return // in the snapshot that comes; another pane's
      return on.data(unescape(l.subarray(head.startsWith('%o') ? l.indexOf(32, 8) + 1 : l.indexOf(58) + 2)), false)
    }
    const s = dec.decode(l)
    if (s.startsWith('%begin ')) {
      const tag = s.slice(7)
      block = { tag, mine: tag.endsWith(' 1'), lines: [] }
    } else if (s === `%pause ${at}`) {
      // it fell behind: tmux dropped the rest, so the screen is read again
      live = false
      send(`refresh-client -A '${at}:continue'`, 1, snap)
    } else if (s.startsWith('%subscription-changed dd ')) {
      if (!s.slice(0, s.indexOf(' : ')).endsWith(` ${at}`)) return
      const [dead, code, signal, w, h, ...by] = s.slice(s.indexOf(' : ') + 3).split(',')
      // tmux marks a pane dead as its output closes, maybe before it knows how the program ended: it reports that next.
      // 3.2 never tells of a signal: then the wait ends before tmux drops the pane (lib/tmux.ts, 3 s). macOS: its name.
      if (dead === '1' && !code && !signal) return void (late ??= setTimeout(() => exit(128), 2000))
      if (dead === '1') return exit(code ? Number(code) : 128 + (Number(signal) || 0))
      told(Number(w), Number(h), by.join(','))
    } else if (s.startsWith(`%session-renamed ${session} `) && termOf(s.slice(s.lastIndexOf(' ') + 1))) {
      exit(0) // moved to another place (hostd's term.move): gone from this one
    } else if (s === '%exit' || s.startsWith('%exit ')) exit(late ? 128 : live ? null : -1, refused || undefined)
    else if (s && !s.startsWith('%')) refused = s // an error before any block: its command line did not parse
  }
  const resize = (cols: number, rows: number, by: string) => {
    size = { cols, rows, by }
    if (!at) return
    last = `${cols},${rows},${by}`
    // watched anew: another client may take the size back before tmux's next report, and tmux tells only a change
    send(`set-option -t ${at} @dd_by ${arg(by)} ; resize-window -t ${at} -x ${cols} -y ${rows} ; ${WATCH}`, 3)
  }
  const input = (s: string) => {
    // The human's hand takes it from an agent (lib/tmux.ts tmuxAgent) before the key: tmux knows whose it is, a flag kept
    // here would be a second old.
    if (typed(s))
      send(
        `display-message -p -t ${at} '#{@dd_agent}' ; set-option -u -t ${at} @dd_agent`,
        2,
        (r) => r?.[0]?.[0] && send('wait-for -S dd-said'),
      )
    keys(at, s).forEach((k) => send(k))
  }
  return {
    // tmux's stdout
    feed(b: Uint8Array) {
      const all = rest.length ? new Uint8Array(rest.length + b.length) : b
      if (rest.length) (all.set(rest), all.set(b, rest.length))
      let from = 0
      for (let i = all.indexOf(10); i >= 0; i = all.indexOf(10, from)) {
        line(all.subarray(from, all[i - 1] === 13 ? i - 1 : i))
        from = i + 1
      }
      rest = all.slice(from)
    },
    start() {
      const what = '#{pane_id} #{session_id} #{window_width} #{window_height} #{@dd_by}'
      send(`list-panes -s -t ${arg(`=${tmuxName(argv)}:`)} -F ${arg(what)}`, 1, (r) => {
        // the first one made: a program may have split the window, before it too
        const panes = (r?.[0] ?? []).map((l) => l.split(' '))
        const [id = '', of = '', w, h, ...who] =
          panes.toSorted((a, b) => Number(a[0]!.slice(1)) - Number(b[0]!.slice(1)))[0] ?? []
        const by = who.join(' ')
        at = id
        session = of
        if (!at) return exit(-1, refused || 'tmux: no terminal')
        send('refresh-client -f pause-after=3')
        if (!by || by === size.by || early.some(typed)) {
          resize(size.cols, size.rows, size.by)
          on.size(size.cols, size.rows, size.by)
        } else {
          send(WATCH)
          told(Number(w), Number(h), by)
        }
        snap()
        early.splice(0).forEach(input)
      })
    },
    // Nothing came for a while, and all that came is read. tmux may hold the rest of the output of a client that fell
    // behind: its %pause, queued after another notice, goes out only with a next write to that client (3.4 to 3.8).
    // Never while the client does not read: the answer then waits in the same queue.
    nudge() {
      if (drew) send("display-message -p ''")
      drew = false
    },
    input: (s: string) => void (at ? input(s) : early.push(s)),
    resize,
    said: () => refused, // what tmux refused, or said as it died
  }
}

// The mouse, the wheel and the keyboard over a workspace's screen, as its page gets them (protocol ScreenInput).
import type { ScreenInput, ScreenState } from '../protocol.ts'
import { imeKey, keyChar, MAC } from './keys.ts'
import { touch } from './phone.tsx'
import type { Player } from './screen-player.ts'
import type { ScreenScroll } from './screen-scroll.ts'

const BUTTONS = ['left', 'middle', 'right'] as const
const TEXT_MAX = 20_000 // one text input's
const WHEEL_MAX = 10_000
const LINE = 16 // a wheel that counts in lines
const SLOP = 8 // px before a finger scrolls
const HELD_MS = 500 // a finger at rest so long
const FLICK_MS = 100 // a finger's speed is that of its last moves
type Mods = Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>

// What a human types as an address: a scheme is optional, http for this host's own servers. null: no web address.
export function webAddress(text: string) {
  const s = text.trim()
  if (!s) return null
  const own = /^(localhost|\[[\da-f:]+\]|\d+(\.\d+){3}|[^/.:]+:\d+)([:/?#]|$)/i.test(s),
    port = /^:\d+/.test(s)
  const u = URL.parse(
    /^[a-z][a-z\d+.-]*:\/\//i.test(s) ? s : port ? `http://localhost${s}` : `${own ? 'http' : 'https'}://${s}`,
  )
  return u && /^https?:$/.test(u.protocol) ? u.href : null
}
// A page's address without what webAddress adds, for a phone's short row.
export const barAddress = (url: string) => url.replace(/^http:\/\/localhost(?=:)|^(https|app):\/\//, '')
// A page's address as a tab names it: its port on the host itself, else its host.
export const shortAddress = (url: string) => {
  const u = URL.parse(url)
  return !u ? '' : u.port && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) ? `:${u.port}` : u.host
}

// box: the drawn page; keys: the field that has the focus for it (a paste and an IME need one). mac: the host is a Mac.
// touched, typed: at once, before the host answers; typed's '\b' takes one back, '\r' is Enter. Returns what takes it all off.
export function screenInput(o: {
  box: HTMLElement
  keys: HTMLTextAreaElement
  mac: () => boolean
  state: () => ScreenState | undefined
  send: (x: ScreenInput) => void
  scroll: Pick<ScreenScroll, 'begins' | 'stops' | 'by' | 'end'>
  here: Pick<Player, 'aim' | 'hover' | 'wheel'>
  touched: (e: PointerEvent) => void
  typed: (text: string) => void
  copy: () => void // what is selected, to this machine's clipboard
  holds: () => boolean // a finger at rest is held's; else the page keeps it
  held: (p: { x: number; y: number }) => void // it rested there: the page is told that it left
}) {
  const { box, keys, send } = o
  const off = new AbortController(),
    { signal } = off
  // ⌘ on a Mac is Ctrl to a page on another host, and the other way round.
  const mods = (e: Mods) => {
    const main = MAC ? e.metaKey : e.ctrlKey,
      other = MAC ? e.ctrlKey : e.metaKey,
      [mainBit, otherBit] = o.mac() ? [4, 2] : [2, 4]
    return (e.altKey ? 1 : 0) | (main ? mainBit : 0) | (other ? otherBit : 0) | (e.shiftKey ? 8 : 0)
  }
  const at = (e: MouseEvent) => {
    const r = box.getBoundingClientRect(),
      s = o.state()
    if (!s || !r.width || !r.height) return null
    const to = (v: number, from: number, side: number, max: number) =>
      Math.min(Math.max(((v - from) / side) * max, 0), max - 1)
    return { x: to(e.clientX, r.left, r.width, s.width), y: to(e.clientY, r.top, r.height, s.height) }
  }

  // Moves and wheels: one of each a frame, sent before what comes after them.
  let move: ScreenInput | undefined,
    wheel: (ScreenInput & { do: 'wheel' }) | undefined,
    frame = 0
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    if (move) send(move)
    if (wheel) send(wheel)
    move = wheel = undefined
  }
  const later = () => (frame ||= requestAnimationFrame(flush))
  const now = (x: ScreenInput) => (flush(), send(x))
  const roll = (p: { x: number; y: number }, dx: number, dy: number, mods: number) => {
    const to = mods ? undefined : o.here.wheel(p, dx, dy)
    if (wheel && (wheel.to?.id !== to?.id || wheel.mods !== mods)) flush()
    const sum = (was: number, d: number) => Math.min(Math.max(was + d, -WHEEL_MAX), WHEEL_MAX)
    wheel = { do: 'wheel', ...p, dx: sum(wheel?.dx ?? 0, dx), dy: sum(wheel?.dy ?? 0, dy), mods, to }
    later()
  }

  let pressed: (typeof BUTTONS)[number] | undefined
  const press = (e: MouseEvent, type: 'down' | 'up') => {
    const p = at(e),
      button = BUTTONS[e.button]
    if (!p || !button || (type === 'up' && pressed !== button)) return
    pressed = type === 'down' ? button : undefined
    const el = type === 'down' ? o.here.aim(p) : undefined
    now({ do: 'pointer', type, ...p, el, button, clicks: Math.min(Math.max(e.detail, 1), 3), mods: mods(e) })
  }
  // One finger. A touch page gets it as it is; a mouse's page a click, or a wheel once it moves.
  // Where the page can scroll here (screen-scroll.ts), the page is told that the finger no longer touches it.
  let rests: ReturnType<typeof setTimeout> | undefined
  let finger: { id: number; x: number; y: number; scrolls: boolean; own?: { t: number; y: number }[] } | undefined
  box.addEventListener(
    'pointerdown',
    (e) => {
      box.setPointerCapture(e.pointerId) // a drag goes on outside it
      const p = at(e)
      if (e.pointerType === 'mouse') return
      e.preventDefault() // no mouse events after it: they would click again and raise the keyboard
      if (finger || !p) return
      finger = { id: e.pointerId, x: e.clientX, y: e.clientY, scrolls: false }
      if (o.scroll.stops()) return void (finger.own = [{ t: e.timeStamp, y: e.clientY }])
      o.touched(e)
      if (o.state()!.touch) now({ do: 'pointer', type: 'down', ...p, el: o.here.aim(p) })
      clearTimeout(rests)
      if (o.holds())
        rests = setTimeout(() => {
          finger = undefined
          move = undefined
          if (o.state()?.touch) now({ do: 'pointer', type: 'cancel', ...p })
          o.held(p)
        }, HELD_MS)
    },
    { signal },
  )
  box.addEventListener(
    'pointermove',
    (e) => {
      const p = at(e)
      if (finger?.id !== e.pointerId || !p) return
      const dx = finger.x - e.clientX,
        dy = finger.y - e.clientY,
        toPage = o.state()!.height / box.clientHeight
      if (Math.hypot(dx, dy) >= SLOP) clearTimeout(rests)
      if (finger.own) {
        o.scroll.by(-dy * toPage)
        finger.y = e.clientY
        finger.own = [...finger.own.filter((x) => e.timeStamp - x.t < FLICK_MS), { t: e.timeStamp, y: e.clientY }]
        return
      }
      if (o.state()!.touch) {
        if (!finger.scrolls && Math.hypot(dx, dy) >= SLOP) {
          finger.scrolls = true // decided once: after it the finger is the page's
          if (Math.abs(dy) > Math.abs(dx) && o.scroll.begins(p.x, p.y + dy * toPage, -dy)) {
            finger = { ...finger, y: e.clientY, own: [{ t: e.timeStamp, y: e.clientY }] }
            move = undefined
            return now({ do: 'pointer', type: 'cancel', ...p })
          }
        }
        move = { do: 'pointer', type: 'move', ...p }
        return later()
      }
      if (!finger.scrolls && Math.hypot(dx, dy) < SLOP) return
      finger = { ...finger, x: e.clientX, y: e.clientY, scrolls: true }
      const scale = o.state()!.width / box.clientWidth
      roll(p, dx * scale, dy * scale, 0)
    },
    { signal },
  )
  const lift = (e: PointerEvent) => {
    const p = at(e),
      f = finger
    if (f?.id !== e.pointerId) return
    finger = undefined
    clearTimeout(rests)
    if (f.own) {
      const [first, last] = [f.own[0]!, f.own.at(-1)!],
        still = last.t <= first.t || e.timeStamp - last.t > FLICK_MS / 2
      return o.scroll.end(
        still ? 0 : ((first.y - last.y) / (last.t - first.t)) * (o.state()!.height / box.clientHeight),
      )
    }
    if (!touch()) keys.focus({ preventScroll: true }) // a laptop's touch screen: its keyboard is there
    if (!p) return
    if (o.state()!.touch) return now({ do: 'pointer', type: 'up', ...p })
    if (f.scrolls || e.type === 'pointercancel') return
    const el = o.here.aim(p)
    now({ do: 'pointer', type: 'move', ...p })
    for (const type of ['down', 'up'] as const) now({ do: 'pointer', type, ...p, el, button: 'left', clicks: 1 })
  }
  box.addEventListener('pointerup', lift, { signal })
  box.addEventListener('pointercancel', lift, { signal })
  // iOS sends them after a touch all the same
  box.addEventListener('touchend', (e) => e.preventDefault(), { signal, passive: false })
  box.addEventListener(
    'mousedown',
    (e) => (e.preventDefault(), keys.focus({ preventScroll: true }), press(e, 'down')),
    {
      signal,
    },
  )
  box.addEventListener('mouseup', (e) => press(e, 'up'), { signal })
  box.addEventListener(
    'mousemove',
    (e) => {
      const p = at(e)
      if (!p) return
      if (!e.buttons) box.style.cursor = o.here.hover(p)
      move = { do: 'pointer', type: 'move', ...p, mods: mods(e) }
      later()
    },
    { signal },
  )
  box.addEventListener('contextmenu', (e) => e.preventDefault(), { signal }) // the page gets the right button
  box.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      const p = at(e)
      if (!p) return
      const by = e.deltaMode ? LINE : 1
      roll(p, e.deltaX * by, e.deltaY * by, mods(e))
    },
    { signal, passive: false },
  )

  const held = new Map<string, ScreenInput & { do: 'key' }>() // by its code: let go as the focus leaves
  const letGo = () => {
    for (const k of held.values()) send({ ...k, type: 'up', text: undefined, mods: 0 })
    held.clear()
  }
  const type = (text: string) => {
    o.typed(text)
    for (let i = 0, end; i < text.length; i = end) {
      end = i + TEXT_MAX
      if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? '')) end-- // never through an emoji
      now({ do: 'text', text: text.slice(i, end) })
    }
  }
  const MAIN = MAC ? 'Meta' : 'Control'
  keys.addEventListener(
    'keydown',
    (e) => {
      if (imeKey(e) || e.key === 'Dead' || e.key === 'Unidentified') return // the field takes it: input below
      if ((MAC ? e.metaKey : e.ctrlKey) && !e.altKey && keyChar(e) === 'v') return // paste below: the clipboard is this machine's
      if ((MAC ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey && /^[cx]$/.test(keyChar(e)) && !e.repeat) o.copy() // before the page cuts it
      if (e.key === MAIN) return // a modifier alone: it goes with its key
      e.preventDefault()
      e.stopPropagation()
      const typed = e.key === 'Enter' ? '\r' : [...e.key].length === 1 ? e.key : undefined
      // AltGr and a Mac's ⌥ type a character of their own; any other Alt, Ctrl or ⌘ makes a shortcut
      const own = e.getModifierState('AltGraph') || (MAC && e.altKey && !e.ctrlKey && !e.metaKey)
      const text = own || !(e.altKey || e.ctrlKey || e.metaKey) ? typed : undefined
      const k = { do: 'key', key: e.key, code: e.code, keyCode: e.keyCode, mods: text ? mods(e) & 8 : mods(e) } as const
      now({ ...k, type: 'down', ...(text && { text }) })
      if (text || e.key === 'Backspace') o.typed(text ?? '\b')
      held.set(e.code, { ...k, type: 'up' })
    },
    { signal },
  )
  keys.addEventListener(
    'keyup',
    (e) => {
      const k = held.get(e.code)
      if (k) (held.delete(e.code), now(k))
      if (e.key === 'Meta') letGo() // macOS sends no keyup for a key let go under ⌘
    },
    { signal },
  )
  keys.addEventListener('blur', letGo, { signal })
  const written = () => {
    const text = keys.value
    keys.value = ''
    if (text) type(text)
  }
  keys.addEventListener('input', (e) => (e as InputEvent).isComposing || written(), { signal })
  keys.addEventListener('compositionend', written, { signal })
  return () => {
    letGo()
    cancelAnimationFrame(frame)
    clearTimeout(rests)
    off.abort()
  }
}

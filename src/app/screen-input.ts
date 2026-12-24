// The mouse, the wheel and the keyboard over a workspace's screen, as its page gets them (protocol ScreenInput).
import type { ScreenInput, ScreenState } from '../protocol.ts'
import { imeKey, keyChar, MAC } from './keys.ts'

const BUTTONS = ['left', 'middle', 'right'] as const
const TEXT_MAX = 20_000 // one text input's
const WHEEL_MAX = 10_000
const LINE = 16 // a wheel that counts in lines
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
// A page's address as a tab names it: its port on the host itself, else its host.
export const shortAddress = (url: string) => {
  const u = URL.parse(url)
  return !u ? '' : u.port && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) ? `:${u.port}` : u.host
}

// box: the drawn page; keys: the field that has the focus for it (a paste and an IME need one). mac: the host is a Mac.
// Returns what takes it all off.
export function screenInput(o: {
  box: HTMLElement
  keys: HTMLTextAreaElement
  mac: () => boolean
  state: () => ScreenState | undefined
  send: (x: ScreenInput) => void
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

  let pressed: (typeof BUTTONS)[number] | undefined
  const press = (e: MouseEvent, type: 'down' | 'up') => {
    const p = at(e),
      button = BUTTONS[e.button]
    if (!p || !button || (type === 'up' && pressed !== button)) return
    pressed = type === 'down' ? button : undefined
    now({ do: 'pointer', type, ...p, button, clicks: Math.min(Math.max(e.detail, 1), 3), mods: mods(e) })
  }
  box.addEventListener('pointerdown', (e) => box.setPointerCapture(e.pointerId), { signal }) // a drag goes on outside it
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
      if (p) ((move = { do: 'pointer', type: 'move', ...p, mods: mods(e) }), later())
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
      const by = e.deltaMode ? LINE : 1,
        sum = (was: number, d: number) => Math.min(Math.max(was + d * by, -WHEEL_MAX), WHEEL_MAX)
      wheel = { do: 'wheel', ...p, dx: sum(wheel?.dx ?? 0, e.deltaX), dy: sum(wheel?.dy ?? 0, e.deltaY), mods: mods(e) }
      later()
    },
    { signal, passive: false },
  )

  const held = new Map<string, ScreenInput & { do: 'key' }>() // by its code: let go as the focus leaves
  const letGo = () => {
    for (const k of held.values()) send({ ...k, type: 'up', text: undefined, mods: 0 })
    held.clear()
  }
  const type = (text: string) => {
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
      if (e.key === MAIN) return // a modifier alone: it goes with its key
      e.preventDefault()
      e.stopPropagation()
      const typed = e.key === 'Enter' ? '\r' : [...e.key].length === 1 ? e.key : undefined
      // AltGr and a Mac's ⌥ type a character of their own; any other Alt, Ctrl or ⌘ makes a shortcut
      const own = e.getModifierState('AltGraph') || (MAC && e.altKey && !e.ctrlKey && !e.metaKey)
      const text = own || !(e.altKey || e.ctrlKey || e.metaKey) ? typed : undefined
      const k = { do: 'key', key: e.key, code: e.code, keyCode: e.keyCode, mods: text ? mods(e) & 8 : mods(e) } as const
      now({ ...k, type: 'down', ...(text && { text }) })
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
    off.abort()
  }
}

// A finger's scroll of a screen's page, drawn here at once from what the host sent ahead (protocol/screen.ts
// ScreenAhead). The host scrolls its page to the same place; from the picture that shows it, the host's pictures go on.
import {
  readScreenTile,
  SCREEN_FRAME,
  SCREEN_SCALE,
  SCREEN_TILE,
  type ScreenFrame,
  type ScreenAhead,
  type ScreenInput,
} from '../../protocol.ts'

const TELL_MS = 100, // between two words to the host while the finger moves
  SLOWS = 0.998, // a let go page's speed, each ms, as iOS has it
  STOPS = 0.02, // px a ms
  LOST_MS = 4000 // no word from the host: its pictures anyway

export function screenScroll(o: { canvas: HTMLCanvasElement; send: (x: ScreenInput) => void }) {
  const { canvas } = o,
    ctx = canvas.getContext('2d')!
  const tiles = new Map<string, ImageBitmap | null>() // null: it decodes
  let ahead: ScreenAhead | null = null,
    y = 0, // where the page shows here
    n = 0, // of the newest scroll
    came = 0, // the n that the host's pictures show
    base: HTMLCanvasElement | undefined, // the picture that the scroll began from; undefined: no scroll here
    next: HTMLCanvasElement | undefined, // the host's newest picture of the place it ends at
    from = 0, // y in base
    held = false, // by the finger
    speed = 0,
    goal = 0, // where it stops by itself
    at = 0,
    frame = 0,
    toldAt = 0,
    rests: number | undefined, // where the host says that the newest scroll ended
    lost: ReturnType<typeof setTimeout> | undefined

  const like = () => Object.assign(document.createElement('canvas'), { width: canvas.width, height: canvas.height })
  const inside = (r: ScreenAhead['view'], px: number, py: number) =>
    px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height
  const clamp = (v: number) => Math.min(Math.max(v, 0), ahead?.max ?? 0)
  const tileAt = (py: number) => tiles.get(ahead!.tiles[Math.floor(py / SCREEN_TILE) - ahead!.first] ?? '')

  const paint = () => {
    if (!ahead || !base) return
    const { view, pins } = ahead,
      s = SCREEN_SCALE,
      shown = Math.round(y * s) / s // whole pixels: else a seam shows between two tiles
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.drawImage(base, 0, 0) // what is around the view, and the pins
    ctx.beginPath()
    ctx.rect(view.x * s, view.y * s, view.width * s, view.height * s)
    ctx.clip()
    const hollow = (r: ScreenAhead['view']) => {
      ctx.beginPath()
      ctx.rect(0, 0, canvas.width, canvas.height)
      ctx.rect(r.x * s, r.y * s, r.width * s, r.height * s)
      ctx.clip('evenodd')
    }
    for (const p of pins) hollow(p)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ahead.tiles.forEach((name, i) => {
      const img = tiles.get(name),
        top = (ahead!.first + i) * SCREEN_TILE - shown
      if (img && top < view.height && top + img.height > 0)
        ctx.drawImage(img, view.x * s, (view.y + top) * s, img.width * s, img.height * s)
    })
    // the sharp part that still shows, without the pins it was under
    const by = Math.round(from * s) / s - shown
    for (const p of pins) hollow({ ...p, y: p.y + by })
    ctx.beginPath()
    ctx.rect(view.x * s, (view.y + by) * s, view.width * s, view.height * s)
    ctx.clip()
    ctx.drawImage(base, 0, by * s)
    ctx.restore()
  }
  const drop = () => {
    if (held) o.send({ do: 'scroll', y, n: ++n, end: true }) // else the host would send no picture
    came = n
    if (frame) cancelAnimationFrame(frame)
    clearTimeout(lost)
    for (const c of [base, next]) if (c) c.width = 0 // iOS counts a canvas until it is empty
    base = next = undefined
    held = false
    frame = speed = 0
  }
  // The host's pictures again, once nothing moves here and they show this place.
  const settle = () => {
    if (!base || held || speed || came !== n) return
    if (next) ctx.drawImage(next, 0, 0)
    drop()
    y = rests ?? y
  }
  const tell = (end: boolean, to = y) => {
    toldAt = performance.now()
    o.send({ do: 'scroll', y: to, n: ++n, end })
    next = rests = undefined
    if (!end) return
    clearTimeout(lost)
    lost = setTimeout(() => ((came = n), (speed = 0), settle()), LOST_MS)
  }
  const tick = (now: number) => {
    frame = 0
    if (speed && !held) {
      const ms = Math.max(0, now - at)
      at = now
      const left = speed * SLOWS ** ms
      y = clamp(y + (left - speed) / Math.log(SLOWS))
      speed = Math.abs(left) < STOPS || y === goal ? 0 : left
      if (!speed) y = goal
    }
    paint()
    if (held && now - toldAt > TELL_MS) tell(false)
    if (speed) later()
    else settle()
  }
  const later = () => (frame ||= requestAnimationFrame(tick))

  return {
    // The pictures wait: draw them on this instead, or drop them (null). undefined: no scroll here.
    get over(): HTMLCanvasElement | null | undefined {
      return base && (came === n ? (next ??= like()) : null)
    },
    take({ kind, data }: ScreenFrame) {
      if (kind === SCREEN_FRAME.tile) {
        const { name, data: b } = readScreenTile(data)
        tiles.set(name, null)
        void createImageBitmap(new Blob([b], { type: 'image/webp' })).then(
          (img) => {
            if (!tiles.has(name)) return img.close()
            tiles.get(name)?.close()
            tiles.set(name, img)
            if (base) later()
          },
          () => tiles.delete(name),
        )
        return
      }
      const said = JSON.parse(new TextDecoder().decode(data)) as unknown
      if (kind === SCREEN_FRAME.here) {
        came = said as number
        return settle()
      }
      ahead = said as ScreenAhead | null
      for (const [name, img] of tiles)
        if (!ahead?.tiles.includes(name)) {
          img?.close()
          tiles.delete(name)
        }
      if (ahead && !base) y = ahead.y
      if (ahead && came === n) rests = ahead.y
      if (!ahead) drop()
    },
    // Whether a finger that went from there (of the picture) by dy scrolls the page here.
    begins(px: number, py: number, dy: number) {
      if (!ahead || !ahead.max || !inside(ahead.view, px, py) || ahead.pins.some((r) => inside(r, px, py))) return false
      const { view } = ahead
      if (ahead.holes.some((r) => inside(r, px - view.x, py - view.y + y))) return false
      const edge = dy > 0 ? y - 1 : y + view.height + 1
      if (edge > 0 && edge < ahead.max + view.height && !tileAt(edge)) return false // nothing to show there yet
      if (!base) {
        base = like()
        base.getContext('2d')!.drawImage(canvas, 0, 0)
        from = y
      }
      next = undefined
      held = true
      clearTimeout(lost)
      return true
    },
    // The page goes on by itself: a finger stops it, and is no tap.
    stops() {
      if (!speed) return false
      speed = 0
      held = true
      return true
    },
    by(dy: number) {
      if (!held) return
      y = clamp(y - dy)
      later()
    },
    // px a ms, down the page. The host hears at once where it ends.
    end(v: number) {
      if (!held) return
      held = false
      speed = Math.abs(v) < STOPS ? 0 : v
      at = performance.now()
      goal = speed ? clamp(y + (Math.sign(speed) * STOPS - speed) / Math.log(SLOWS)) : y
      tell(true, goal)
      later()
    },
    // The picture has another size: the host tells anew what it sent for the old one.
    stop: drop,
    drop() {
      drop()
      for (const img of tiles.values()) img?.close()
      tiles.clear()
      ahead = null
    },
  }
}
export type ScreenScroll = ReturnType<typeof screenScroll>

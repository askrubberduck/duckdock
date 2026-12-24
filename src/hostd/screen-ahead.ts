// What a phone needs to scroll a page by itself (protocol/screen.ts ScreenAhead): the page's content some screens
// around, without the page noticing. Page.captureScreenshot beyond the viewport changes the page's size and scrolls it;
// a snapshot of the content's layer does not. It draws the whole layer in the page's own thread, so it is rare.
import { type ScreenAhead, SCREEN_SCALE, SCREEN_TILE } from '../protocol.ts'
import { within } from './proc.ts'

const AROUND = 3, // screens below the shown one, and above it
  REACH = 3500, // Chrome paints a layer 4000 px around the view
  AREA_MAX = 12_000_000, // CSS px of the content, and twice that of its layers: past it a snapshot takes seconds
  PNG_MAX = 24 << 20, // of the layers, in base64
  TRIES = 20, // for a word of the layers
  WORK_PART = 10, // a snapshot's time to the pause after it: the page has its thread for the rest
  ANSWER_MS = 3000,
  SOON_MS = 100,
  LAYERS_MAX = 30,
  SPOTS_MAX = 200

// In the page's isolated world (screen-web.ts IN_PAGE). look: the scroller and what a finger may not scroll. roll: the
// scroll itself. tell('moved'): the page scrolled by itself, once after each look.
export const AHEAD_IN_PAGE = `{
  let scroller, view, want = 0, armed = false, landed = 0
  const tall = (e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY)
  const rect = (r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })
  const pinned = (e) => {
    for (; e && e !== scroller; e = e.parentElement ?? e.getRootNode().host) {
      const s = getComputedStyle(e)
      if (s.position === 'fixed') return e
      if (s.position !== 'sticky') continue
      const b = e.getBoundingClientRect()
      if (Math.abs(b.top - view.y - parseFloat(s.top)) < 1 || Math.abs(view.y + view.height - b.bottom - parseFloat(s.bottom)) < 1) return e
    }
  }
  const look = () => {
    scroller = undefined
    const root = document.scrollingElement, all = document.querySelectorAll('*'), { innerWidth: w, innerHeight: h } = window
    if (!root || all.length > 20000) return null
    const inner = [...all].filter((e) => e !== root && e !== document.body && tall(e))
    const fixed = [document.documentElement, document.body].some((e) => e && /hidden|clip/.test(getComputedStyle(e).overflowY))
    if (root.scrollHeight > h + 1 && !fixed) scroller = root
    else scroller = inner.find((e) => e.clientWidth * e.clientHeight > (w * h) / 2)
    if (!scroller) return null
    const r = scroller.getBoundingClientRect()
    view = scroller === root ? { x: 0, y: 0, width: root.clientWidth, height: h } : { x: r.x + scroller.clientLeft, y: r.y + scroller.clientTop, width: scroller.clientWidth, height: scroller.clientHeight }
    const pins = new Set()
    for (let y = view.y + 4; y < view.y + view.height; y += 24)
      for (let x = view.x + 4; x < view.x + view.width; x += 40) {
        const e = document.elementFromPoint(x, y)
        const p = e && (scroller.contains(e) ? pinned(e) : e)
        if (p) pins.add(p)
      }
    want = scroller.scrollTop
    armed = true
    let back = 'white'
    for (let e = scroller; e; e = e.parentElement) {
      const c = getComputedStyle(e === root && document.body ? document.body : e).backgroundColor, r = getComputedStyle(e).backgroundColor
      const own = [r, c].find((x) => !/^(transparent|rgba\\(.*, 0\\))$/.test(x))
      if (own) { back = own; break }
    }
    const holes = [...inner, ...document.querySelectorAll('iframe')].filter((e) => e !== scroller && !e.contains(scroller))
    return {
      y: want, max: scroller.scrollHeight - scroller.clientHeight, view, back,
      pins: [...pins].map((e) => rect(e.getBoundingClientRect())),
      holes: holes.map((e) => {
        const b = rect(e.getBoundingClientRect()), at = { ...b, x: b.x - view.x, y: b.y - view.y + want }
        return { ...at, full: { x: at.x - e.scrollLeft, y: at.y - e.scrollTop, width: e.scrollWidth, height: e.scrollHeight } }
      }),
    }
  }
  // Whether what e draws at this place of the picture goes with the scroll.
  const goes = (e, x, y, width, height) => {
    if (e.nodeType === 9) return scroller === document.scrollingElement
    if (e.nodeType !== 1) e = e.parentElement
    if (!e || !scroller.contains(e) || pinned(e)) return false
    if (e !== scroller || e === document.scrollingElement) return true
    const b = scroller.getBoundingClientRect() // its own box, not its content
    return Math.abs(b.x - x) > 1 || Math.abs(b.y - y) > 1 || Math.abs(b.width - width) > 1 || Math.abs(b.height - height) > 1
  }
  const frame = () => new Promise((r) => { requestAnimationFrame(r); setTimeout(r, 200) })
  const roll = async (y) => {
    if (!scroller?.isConnected) return
    const was = scroller.scrollTop
    want = y
    scroller.scrollTo({ top: y, behavior: 'instant' })
    want = scroller.scrollTop
    if (want !== was) {
      await frame()
      landed = Date.now()
    }
    return { at: landed, y: want }
  }
  addEventListener('scroll', (e) => {
    if (!armed || (e.target !== scroller && e.target !== document) || Math.abs(scroller.scrollTop - want) <= 1) return
    armed = false
    duckdockField('moved')
  }, { capture: true, passive: true })
  globalThis.duckdockAhead = { look, roll, frame, goes }
}`

type Rect = ScreenAhead['view']
type Look = Pick<ScreenAhead, 'y' | 'max' | 'view' | 'pins'> & {
  back: string // the colour under it all
  holes: (Rect & { full: Rect })[] // full: with what is scrolled out of it
}
type Layer = {
  layerId: string
  width: number
  height: number
  drawsContent: boolean
  backendNodeId?: number
  paintCount: number
  offsetX: number
  offsetY: number
  transform?: number[]
  scrollRects?: { rect: ScreenAhead['view']; type: string }[]
}
// The content as the helper page draws it: its layers in their order, each a PNG at its place.
export interface Content {
  width: number
  height: number
  back: string
  parts: { png: string; x: number; y: number; clip?: Rect }[]
}
export interface Ahead {
  told: ScreenAhead
  tiles: Map<string, Uint8Array> // by their names in told, the first to send first
}

export type AheadOf = ReturnType<typeof createAhead>
// cut: the content as tiles, those at these numbers from the top; no content: the last one's.
export function createAhead(o: {
  call: <R>(method: string, params?: object) => Promise<R>
  cut: (tiles: number[], content?: Content) => Promise<string[]>
}) {
  let context: number | undefined, // the page's isolated world
    layers: Layer[] = [],
    on = false,
    tries = 0,
    turn = 0, // a scroll or a new page: what was read before it is old
    taken = '', // the layers and their paint that the last content shows
    nextAt = 0,
    byNumber = new Map<number, { name: string; data: Uint8Array }>()
  let now: Ahead | undefined

  const inPage = async <R>(call: string, ...args: number[]) => {
    if (context === undefined) return
    const r = await within(
      o.call<{ result: { value?: R } }>('Runtime.callFunctionOn', {
        functionDeclaration: `(...a) => duckdockAhead.${call}(...a)`,
        executionContextId: context,
        arguments: args.map((value) => ({ value })),
        awaitPromise: true,
        returnByValue: true,
      }),
      ANSWER_MS,
      () => undefined,
    ).catch(() => undefined) // the page went
    return r?.result.value ?? undefined
  }
  // The page stands elsewhere; its content may be the same.
  const moved = () => {
    turn++
    now = undefined
  }
  const forget = () => {
    moved()
    taken = ''
    byNumber = new Map()
  }

  async function snapshot(l: Layer) {
    const { snapshotId } = await o.call<{ snapshotId: string }>('LayerTree.makeSnapshot', { layerId: l.layerId })
    try {
      const { dataURL } = await o.call<{ dataURL: string }>('LayerTree.replaySnapshot', {
        snapshotId,
        scale: 1 / SCREEN_SCALE,
      })
      return dataURL.slice(dataURL.indexOf(',') + 1)
    } finally {
      void o.call('LayerTree.releaseSnapshot', { snapshotId }).catch(() => {})
    }
  }
  const css = (r: Rect) => ({
    x: r.x / SCREEN_SCALE,
    y: r.y / SCREEN_SCALE,
    width: r.width / SCREEN_SCALE,
    height: r.height / SCREEN_SCALE,
  })
  const holds = (a: Rect, b: Rect) =>
    b.x >= a.x - 1 && b.y >= a.y - 1 && b.x + b.width <= a.x + a.width + 1 && b.y + b.height <= a.y + a.height + 1
  const goes = async (node: number, at: Rect) => {
    const { object } = await o.call<{ object: { objectId: string } }>('DOM.resolveNode', {
      backendNodeId: node,
      executionContextId: context,
    })
    const r = await o.call<{ result: { value?: boolean } }>('Runtime.callFunctionOn', {
      functionDeclaration: '(...a) => duckdockAhead.goes(...a)',
      objectId: object.objectId,
      arguments: [{ objectId: object.objectId }, ...[at.x, at.y, at.width, at.height].map((value) => ({ value }))],
      returnByValue: true,
    })
    void o.call('Runtime.releaseObject', object).catch(() => {})
    return r.result.value === true
  }
  // The layers that go with the scroll, each with its place in the content. undefined: too many to read.
  const moving = async (p: Look) => {
    const drawn = layers.flatMap((l) => {
      const m = l.transform ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
      if (!l.drawsContent || !l.backendNodeId || m[0] !== 1 || m[5] !== 1 || m[1] || m[4]) return []
      return [{ l, at: css({ x: l.offsetX + m[12]!, y: l.offsetY + m[13]!, width: l.width, height: l.height }) }]
    })
    if (drawn.length > LAYERS_MAX) return
    const go = await Promise.all(drawn.map(({ l, at }) => goes(l.backendNodeId!, at).catch(() => false)))
    return drawn
      .filter((_, i) => go[i])
      .map(({ l, at }) => ({ l, at: { ...at, x: at.x - p.view.x, y: at.y - p.view.y + p.y } }))
  }

  return {
    get now() {
      return now
    },
    forget,
    moved,
    // The page's own events, as they come.
    hear(method: string, params: unknown, main: string) {
      if (method === 'Runtime.executionContextCreated') {
        const { context: c } = params as { context: { id: number; name: string; auxData?: { frameId?: string } } }
        if (c.name !== 'duckdock' || c.auxData?.frameId !== main) return
        context = c.id
        on = false
        tries = 0
        layers = []
        forget()
      } else if (method === 'LayerTree.layerTreeDidChange') layers = (params as { layers?: Layer[] }).layers ?? layers
    },
    // Reads the page as it stands. A number: not yet, again in so many ms.
    async look(): Promise<number | undefined> {
      if (!on) {
        on = true
        await o.call('LayerTree.enable')
      }
      const mine = turn
      const p = await inPage<Look>('look')
      if (!p) return void forget()
      if (!layers.length) {
        if (++tries > TRIES) return
        await inPage('frame') // Chrome tells the layers with a frame, and a page at rest draws none
        return SOON_MS
      }
      const width = Math.round(p.view.width),
        height = Math.round(p.max + p.view.height),
        parts = (await moving(p))?.filter(
          ({ at }) => at.x < width && at.y < height && at.x + at.width > 0 && at.y + at.height > 0,
        ),
        area = parts?.reduce((sum, { at }) => sum + at.width * at.height, 0) ?? 0
      if (!parts?.length || area > 2 * AREA_MAX || width * height > AREA_MAX) return void forget()
      const paint = `${width}x${height} ${p.back} ${parts.map(({ l, at }) => `${l.layerId} ${l.width}x${l.height} ${l.paintCount} ${Math.round(at.x)} ${Math.round(at.y)}`).join()}`
      let content: Content | undefined
      if (paint !== taken) {
        const from = Date.now()
        if (from < nextAt) return nextAt - from
        content = { width, height, back: p.back, parts: [] }
        let size = 0
        for (const x of parts) {
          // the content of a list with a scroll of its own shows only within it
          const clip = p.holes.find((h) => holds(h.full, x.at) && !holds(h, x.at))
          const png = await snapshot(x.l).catch(() => '') // one with no picture of its own: a video
          size += png.length
          if (size > PNG_MAX) return void forget()
          if (png) content.parts.push({ png, x: x.at.x, y: x.at.y, clip })
        }
        nextAt = Date.now() + (Date.now() - from) * WORK_PART
        if (mine !== turn) return SOON_MS
        taken = paint
        byNumber = new Map()
      }
      const down = p.y + p.view.height,
        reach = Math.min(AROUND * p.view.height, REACH),
        first = Math.floor(Math.max(0, p.y - reach) / SCREEN_TILE),
        last = Math.ceil(Math.min(height, down + reach) / SCREEN_TILE)
      const all = Array.from({ length: Math.max(0, last - first) }, (_, i) => first + i),
        lacks = all.filter((n) => !byNumber.has(n))
      if (lacks.length || content) {
        const cut = await o.cut(lacks, content)
        lacks.forEach((n, i) => {
          const data = Buffer.from(cut[i]!, 'base64')
          byNumber.set(n, { name: Bun.hash(data).toString(36), data })
        })
      }
      if (mine !== turn) return SOON_MS
      const tiles = all.map((n) => byNumber.get(n)!)
      const { y, max, view, pins, holes } = p
      now = {
        told: {
          y,
          max,
          view,
          pins: pins.slice(0, SPOTS_MAX),
          holes: [
            ...holes.slice(0, SPOTS_MAX).map(({ full: _, ...r }) => r),
            // where the page wants the touches for itself: a map, a slider
            ...parts.flatMap(({ l, at }) =>
              (l.scrollRects ?? [])
                .filter((r) => r.type === 'TouchEventHandler')
                .slice(0, SPOTS_MAX)
                .map((r) => css(r.rect))
                .map((r) => ({ ...r, x: r.x + at.x, y: r.y + at.y })),
            ),
          ],
          first,
          tiles: tiles.map((t) => t.name),
        },
        // what is on the view first, then below it, then above
        tiles: new Map(
          [
            ...all.filter((n) => n >= Math.floor(p.y / SCREEN_TILE)),
            ...all.filter((n) => n < Math.floor(p.y / SCREEN_TILE)).reverse(),
          ]
            .map((n) => byNumber.get(n)!)
            .map((t) => [t.name, t.data]),
        ),
      }
    },
    // Nobody scrolls by itself: no more words of the layers.
    stop() {
      forget()
      if (on) void o.call('LayerTree.disable').catch(() => {})
      on = false
      layers = []
      tries = 0
    },
    // When the page came to stand there: frames after it show it. 0: this never scrolled it.
    async roll(y: number) {
      turn++
      const r = await inPage<{ at: number; y: number }>('roll', y)
      if (r && now) now = { ...now, told: { ...now.told, y: r.y } }
      return r?.at ?? 0
    },
  }
}

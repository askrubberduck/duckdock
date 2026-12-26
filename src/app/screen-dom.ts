// A page of a workspace's screen drawn here from its content (protocol/screen.ts ScreenDom), so that text is sharp and
// a scroll or a hover waits for no network. The host's page stays the one page: all that is done goes to it, and what it
// says wins. The content is untrusted: its frame runs no script (rrweb's sandbox) and loads nothing but what hostd sent.
import type { Replayer } from '@rrweb/replay'

import {
  readScreenTile,
  SCREEN_FRAME,
  SCREEN_SCALE,
  type ScreenDom,
  type ScreenFrame,
  type ScreenInput,
  type ScreenRect,
  type ScreenRes,
  type ScreenRest,
  type ScreenState,
} from '../protocol.ts'

const OWN_MS = 3000, // for the host's word on a scroll of ours; what it says of that element till then is of before
  OFF_MAX = 2, // px between a box here and there
  OFF_PART = 0.03, // of the boxes: a widget that differs a little is no other page
  TRIES = 4,
  LINES_MS = 100,
  LOADS_MS = 2000, // a file came so lately: more are on their way
  PATCH_MS = 100,
  TELL_MS = 100, // between two words to the host while a finger moves
  SLOWS = 0.998, // a let go page's speed, each ms, as iOS has it
  STOPS = 0.02 // px a ms
const RULES = [
  '* { scrollbar-width: none !important }', // the host has none, and one here would take the page's width
  '::-webkit-scrollbar { display: none !important }',
  '::selection { background: Highlight; color: HighlightText }', // the frame has no focus: it would be a faint grey
  '.\\:focus { outline: 2px auto Highlight !important }',
]
// What the host's browser gives a page that names no font; with no weight, so that any rule of the page wins.
const baseRules = ({ text, control, mono }: NonNullable<ScreenDom['base']>) => [
  `:where(html) { font-family: "dd ${text}" }`,
  `:where(input, button, select) { font: 13.3333px "dd ${control}" }`,
  `:where(textarea) { font: 13.3333px "dd ${mono}" }`,
]
// Their size is the browser's own.
const CONTROLS = /^(INPUT|SELECT|TEXTAREA|BUTTON|METER|PROGRESS|VIDEO|IFRAME|CANVAS)$/
const RES = 'duckdock-res:'
// Elements that would load or go somewhere, and attributes that name an address; the CSP stops most of it too.
const DEAD = new Set(['script', 'meta', 'base', 'object', 'embed', 'frame', 'frameset', 'portal'])
const ADDRESS =
  /^(rr_dataURL|rr_src|src|srcset|imagesrcset|srcdoc|href|xlink:href|data|poster|background|action|formaction|ping|manifest)$/i
const FINE = /^(blob:|data:image\/|duckdock-res:|#)/i

// The frame's own, stricter than the app's: whatever a page forges, only what hostd sent loads there.
const CSP = "default-src 'none'; img-src blob: data:; style-src blob: 'unsafe-inline'; font-src blob: data:"

type Said = { type?: number; tagName?: unknown; attributes?: Record<string, unknown>; childNodes?: Said[] }
const tameAttrs = (tag: string, a: Record<string, unknown> | undefined) => {
  for (const k of Object.keys(a ?? {}))
    if (DEAD.has(tag) || (ADDRESS.test(k) && !(typeof a![k] === 'string' && tag !== 'iframe' && FINE.test(a![k]))))
      delete a![k]
}
export const tame = (x: Said) => {
  if (x.type === 2 && typeof x.tagName !== 'string') throw new Error('no element') // rrweb would still make one of it
  if (typeof x.tagName === 'string') tameAttrs(x.tagName.toLowerCase(), x.attributes)
  x.childNodes?.forEach(tame)
}

type Event = Exclude<Parameters<Replayer['addEvent']>[0], string>
type Change = {
  source?: number
  id?: number
  x?: number
  y?: number
  width?: number
  height?: number
  node?: Said
  adds?: { node: Said }[]
  attributes?: { id: number; attributes: Record<string, unknown> }[]
  family?: string
  fontSource?: string
  buffer?: boolean
  ranges?: { start: number; startOffset: number; end: number; endOffset: number }[]
  descriptors?: FontFaceDescriptors
}

// The hosts' fonts that came, kept for the app's life. left: faces of the family still to come.
const fonts = new Map<string, Map<string, { faces: FontFace[]; left: number }>>()
export const fontsOf = (host: string) =>
  [...(fonts.get(host) ?? [])].flatMap(([f, x]) => (x.left ? [] : [f.replace(/^dd /, '')]))

const inflate = (b: Uint8Array) =>
  new Response(new Blob([new Uint8Array(b)]).stream().pipeThrough(new DecompressionStream('deflate-raw')))

export function screenDom(o: {
  root: HTMLElement
  host: string
  state: () => ScreenState | undefined
  send: (x: ScreenInput) => void
  drew: () => void // it, or what of it shows on top, changed
  differs: () => void // it does not show what the host's page shows: pictures instead
}) {
  const { root } = o,
    urls = new Map<string, string>() // a file's token -> its blob here
  let player: Replayer | undefined,
    on = false,
    page = { width: 1, height: 1 }, // the host's window, in the page's own px
    islands: ScreenRect[] = [],
    line: Promise<unknown> = Promise.resolve(),
    run = 0,
    n = 0,
    filesAt = 0,
    base: ScreenDom['base'],
    docId = '', // whose ids the content has
    sheet: CSSStyleSheet | undefined, // of the lines' heights
    lining: ReturnType<typeof setTimeout> | undefined,
    patching: ReturnType<typeof setTimeout> | undefined,
    checking: ReturnType<typeof setTimeout> | undefined

  const doc = () => player?.iframe.contentDocument ?? undefined
  const node = (id: number) => {
    const x = player?.getMirror().getNode(id)
    return x?.nodeType === 9 ? (x as Document).scrollingElement : (x as Element | null | undefined)
  }
  const idOf = (e: Element) => player!.getMirror().getId(e)
  const known = (s: string) => s.replace(/duckdock-res:([\w-]+)/g, (all, token: string) => urls.get(token) ?? all)

  const fit = () => {
    const w = root.clientWidth
    if (w && player) player.wrapper.style.transform = `scale(${w / page.width})`
  }
  const sized = new ResizeObserver(fit)
  sized.observe(root)

  // Scrolls: here at once, on the host after it. n: the last one of ours that it was told of, which its word answers.
  const own = new Map<Element, { at: number; n?: number }>()
  const hits = new Map<number, Element>() // by n: what was under the wheel
  let turn = 0
  const mine = (e: Element) => performance.now() - (own.get(e)?.at ?? -OWN_MS) < OWN_MS
  const moves = (e: Element, n?: number) => {
    own.set(e, { at: performance.now(), n })
    clearTimeout(checking) // the last rest was of before
    islands = []
  }
  const keeps = new WeakSet<Element>() // where the page takes the wheel for itself: a map
  const put = (e: Element, x: number, y: number) => {
    if (Math.abs(e.scrollLeft - x) >= 1 || Math.abs(e.scrollTop - y) >= 1)
      e.scrollTo({ left: x, top: y, behavior: 'instant' })
  }
  const toPage = () => page.width / (o.state()?.width ?? page.width)
  const hit = (x: number, y: number) => {
    const k = toPage()
    let e = doc()?.elementFromPoint(x * k, y * k) ?? null
    for (let i; (i = e?.shadowRoot?.elementFromPoint(x * k, y * k)) && i !== e;) e = i
    return e && { e, x: x * k, y: y * k }
  }
  // An auto cursor is the browser's to choose, and it sees the canvas here, not the text.
  const overText = (p: { x: number; y: number }) => {
    const k = toPage(),
      [x, y] = [p.x * k, p.y * k],
      n = doc()?.caretRangeFromPoint(x, y)?.startContainer
    if (n?.nodeType !== 3 || getComputedStyle(n.parentElement!).userSelect === 'none') return false
    const r = doc()!.createRange()
    r.selectNodeContents(n)
    return [...r.getClientRects()].some((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom)
  }
  const up = (e: Element) => e.parentElement ?? (e.getRootNode() as Partial<ShadowRoot>).host ?? null
  // The nearest one around e that a scroll by dx, dy moves.
  const scroller = (e: Element | null, dx: number, dy: number) => {
    const all = doc()?.scrollingElement
    for (; e; e = up(e)) {
      const s = getComputedStyle(e),
        goes = (v: string) => e === all || /auto|scroll/.test(v)
      if (dy && goes(s.overflowY) && (dy > 0 ? e.scrollTop + e.clientHeight < e.scrollHeight - 1 : e.scrollTop > 0))
        return e
      if (dx && goes(s.overflowX) && (dx > 0 ? e.scrollLeft + e.clientWidth < e.scrollWidth - 1 : e.scrollLeft > 0))
        return e
    }
  }

  // Files that came after the content that names them.
  const patch = () => {
    patching = undefined
    const rules = (s: CSSStyleSheet) => {
      let list: CSSRuleList
      try {
        list = s.cssRules
      } catch {
        return // it still loads
      }
      for (let i = 0; i < list.length; i++) {
        const was = list[i]!.cssText,
          now = was.includes(RES) ? known(was) : was
        if (now !== was) (s.deleteRule(i), s.insertRule(now, i))
      }
    }
    const look = (r: Document | ShadowRoot) => {
      for (const e of r.querySelectorAll('*')) {
        for (const a of e.attributes) if (a.value.includes(RES)) a.value = known(a.value)
        if (e.shadowRoot) look(e.shadowRoot)
      }
      for (const s of [...r.styleSheets, ...r.adoptedStyleSheets]) rules(s)
    }
    const d = doc()
    if (d) look(d)
  }
  // Without scripts a canvas is a plain inline element: it gets the box that it has on the host.
  const canvases = () => {
    for (const c of doc()?.querySelectorAll('canvas') ?? []) {
      if (getComputedStyle(c).display !== 'inline') continue
      c.style.display = 'inline-block'
      if (!c.offsetWidth) c.style.width = `${c.getAttribute('width') ?? 300}px`
      if (!c.offsetHeight) c.style.height = `${c.getAttribute('height') ?? 150}px`
    }
  }

  // Browsers round a line's normal height each in its own way: it gets the host's, a rule for each height. Such a rule has
  // no weight either.
  const heights = new Map<string, number>() // of a font
  const heightOf = (c: CSSStyleDeclaration) => {
    const font = `${c.fontStyle} ${c.fontWeight} 1000px ${c.fontFamily}`,
      key = `${c.fontSize} ${font}`
    const had = heights.get(key)
    if (had) return had
    const d = doc()!,
      probe = d.createElement('div'),
      x = d.createElement('canvas').getContext('2d')!
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;margin:0;padding:0;border:0;line-height:normal`
    probe.style.font = font
    probe.textContent = 'x'
    d.documentElement.append(probe)
    x.font = font
    const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = x.measureText('x'),
      gap = Math.max(0, probe.getBoundingClientRect().height - up - down)
    probe.remove()
    const size = (parseFloat(c.fontSize) * SCREEN_SCALE) / 1000,
      h = [up, down, gap].reduce((sum, v) => sum + Math.round(v * size), 0) / SCREEN_SCALE
    heights.set(key, h)
    return h
  }
  const lines = () => {
    clearTimeout(lining)
    lining = undefined
    const d = doc()
    if (!d || !sheet) return
    sheet.disabled = true // read what the page itself says
    const all = [...d.querySelectorAll('body, body *')].map((e) => {
      const c = getComputedStyle(e)
      return [e, c.lineHeight === 'normal' ? `${heightOf(c)}` : null] as const
    })
    for (const [e, h] of all) {
      if (h === e.getAttribute('data-dd-line')) continue
      if (h === null) e.removeAttribute('data-dd-line')
      else e.setAttribute('data-dd-line', h)
    }
    const had = new Set([...sheet.cssRules].map((r) => r.cssText.split('"')[1]))
    for (const h of new Set(all.map(([, h]) => h)))
      if (h && !had.has(h)) sheet.insertRule(`:where([data-dd-line="${h}"]) { line-height: ${h}px }`)
    sheet.disabled = false
  }
  // Our rules, before the page's own.
  const dress = () => {
    const d = doc()!,
      add = (rules: string[]) => {
        const s = d.createElement('style')
        d.documentElement.prepend(s)
        for (const r of rules) s.sheet!.insertRule(r)
        return s.sheet!
      }
    add([...RULES, ...(base ? baseRules(base) : [])])
    sheet = add([])
    lines()
  }

  const settle = (rest: ScreenRest) => {
    let tries = 0
    const check = () => {
      if ([...own.keys()].some(mine)) return // of before; another rest follows the host's word
      for (const [id, x, y] of rest.scrolls) {
        const e = node(id)
        if (e) put(e, x, y)
      }
      const off = rest.boxes.filter(([id, ...box]) => {
        const b = node(id)?.getBoundingClientRect()
        return !b || [b.x, b.y, b.width, b.height].some((v, i) => Math.abs(v - box[i]!) > OFF_MAX)
      })
      if (!tries)
        for (const [id, , , width, height] of off) {
          const e = node(id) as HTMLElement | null | undefined
          if (e && CONTROLS.test(e.nodeName))
            Object.assign(e.style, { boxSizing: 'border-box', width: `${width}px`, height: `${height}px` })
        }
      if (off.length <= rest.boxes.length * OFF_PART) return
      if (performance.now() - filesAt > LOADS_MS && ++tries > TRIES) return o.differs()
      again(500)
    }
    const again = (ms: number) => (checking = setTimeout(check, ms))
    islands = rest.islands
    check()
  }

  let focused: Element | null | undefined
  const focus = (id: number) => {
    focused?.classList.remove(':focus')
    focused = id ? node(id) : null
    if (focused?.matches('input, textarea, select, button, a, [tabindex], [contenteditable]'))
      focused.classList.add(':focus')
  }

  const apply = (event: Event) => {
    const data = event.data as Change
    if (event.type === 2) tame(data.node!)
    if (event.type === 3) {
      if (data.source === 3) {
        const e = node(data.id!)
        if (e && !mine(e)) put(e, data.x!, data.y!)
        return
      }
      if (data.source === 14) {
        // rrweb would keep it for the end of its replay
        const s = doc()!.getSelection()!
        s.removeAllRanges()
        for (const { start, startOffset, end, endOffset } of data.ranges!) {
          const [from, to] = [start, end].map((id) => player!.getMirror().getNode(id)),
            r = doc()!.createRange()
          if (!from || !to) continue
          r.setStart(from, startOffset)
          r.setEnd(to, endOffset)
          s.addRange(r)
        }
        return
      }
      if (data.source === 10) {
        // made in the frame, so that the frame's policy holds for its address: rrweb would make it in the app's window
        const { FontFace: Face } = player!.iframe.contentWindow as unknown as typeof globalThis,
          from = data.buffer ? new Uint8Array(JSON.parse(data.fontSource!) as number[]) : data.fontSource!
        return void doc()!.fonts.add(new Face(data.family!, from, data.descriptors))
      }
      for (const a of data.source === 0 ? data.adds! : []) tame(a.node)
      for (const a of data.source === 0 ? data.attributes! : [])
        tameAttrs(node(a.id)?.nodeName.toLowerCase() ?? '', a.attributes)
    }
    if (event.type === 4 || (event.type === 3 && data.source === 4)) {
      page = { width: data.width!, height: data.height! }
      fit()
    }
    // in the order they came and at once: rrweb would wait by the host's clock
    event.timestamp = ++n
    player!.addEvent(event)
    if (event.type !== 2) return
    on = true
    islands = []
    own.clear()
    hits.clear()
    held = undefined // it was the page's before
    speed = 0
    heights.clear()
    for (const { faces } of fonts.get(o.host)?.values() ?? []) for (const f of faces) doc()!.fonts.add(f)
  }
  const content = async (f: ScreenFrame, mine: number) => {
    const said = await inflate(f.data).text()
    const { Replayer } = await import('@rrweb/replay')
    if (mine !== run) return
    if (!player) {
      player = new Replayer([], {
        root,
        liveMode: true,
        mouseTail: false,
        useVirtualDom: false,
        triggerFocus: false,
        showWarning: false,
      })
      player.iframe.tabIndex = -1
      const own = player.iframe.contentDocument!,
        meta = own.createElement('meta')
      meta.httpEquiv = 'Content-Security-Policy'
      meta.content = CSP
      own.head.append(meta) // the document keeps it when rrweb writes the page anew
      player.startLive(1e15)
      fit()
    }
    const x = JSON.parse(known(said)) as ScreenDom | null
    clearTimeout(checking)
    if (!x) return void (on = false)
    base = x.base ?? base
    docId = x.doc ?? docId
    x.events?.forEach((e) => apply(e as Event))
    if (x.events?.some((e) => (e as Event).type === 2)) dress()
    else if (x.events?.length) lining ??= setTimeout(lines, LINES_MS)
    if (said.includes('canvas')) canvases()
    for (const { n, id, x: left, y, kept } of x.scrolled ?? []) {
      const e = node(id),
        at = hits.get(n)
      if (kept && at) keeps.add(at)
      if (e && own.has(e) && (kept || own.get(e)!.n === n)) {
        own.delete(e)
        put(e, left, y)
      }
    }
    const told = Math.max(0, ...(x.scrolled ?? []).map((w) => w.n))
    for (const n of hits.keys()) if (n <= told) hits.delete(n)
    if (x.focus !== undefined) focus(x.focus)
    if (x.rest) settle(x.rest)
  }
  const file = async (f: ScreenFrame, mine: number) => {
    const { name, data } = readScreenTile(f.data),
      res = JSON.parse(name) as ScreenRes
    filesAt = performance.now()
    if ('token' in res) {
      const text = res.css && known(new TextDecoder().decode(data))
      urls.set(
        res.token,
        URL.createObjectURL(new Blob([text ?? new Uint8Array(data)], { type: res.css ? 'text/css' : res.type })),
      )
      patching ??= setTimeout(patch, PATCH_MS)
      return
    }
    const face = new FontFace(res.font, await inflate(data).arrayBuffer(), { weight: res.weight, style: res.style })
    const all = fonts.get(o.host) ?? new Map<string, { faces: FontFace[]; left: number }>(),
      family = all.get(res.font) ?? { faces: [], left: 0 }
    fonts.set(o.host, all.set(res.font, family))
    family.faces.push(face)
    family.left = res.left
    if (mine !== run) return
    doc()?.fonts.add(face)
    await face.load().catch(() => {})
    heights.clear()
    lining ??= setTimeout(lines, LINES_MS)
  }

  // A finger's scroll, as iOS has it.
  let held: Element | undefined,
    speed = 0,
    last = 0,
    told = 0,
    frame = 0
  const tell = (e: Element, end: boolean) => {
    told = performance.now()
    moves(e, ++turn)
    o.send({ do: 'scroll', y: Math.max(0, e.scrollTop), n: turn, end, el: { doc: docId, id: idOf(e) } })
  }
  const roll = (e: Element, dy: number) => {
    moves(e)
    e.scrollBy({ top: dy, behavior: 'instant' })
    if (performance.now() - told > TELL_MS) tell(e, false)
  }
  const fly = (now: number) => {
    const e = held
    frame = 0
    if (!e || !speed) return
    const was = e.scrollTop,
      left = speed * SLOWS ** Math.max(0, now - last)
    last = now
    roll(e, (left - speed) / Math.log(SLOWS))
    speed = Math.abs(left) < STOPS || (e.scrollTop === was && Math.abs(left) < 0.5) ? 0 : left
    if (speed) frame = requestAnimationFrame(fly)
    else (tell(e, true), (held = undefined))
  }

  let hovered: Element[] = []
  const stop = () => {
    run++
    on = false
    islands = []
    line = Promise.resolve()
    clearTimeout(patching)
    clearTimeout(checking)
    clearTimeout(lining)
    patching = lining = sheet = undefined
    cancelAnimationFrame(frame)
    held = focused = undefined
    hovered = []
    own.clear()
    player?.destroy()
    player = undefined
    for (const u of urls.values()) URL.revokeObjectURL(u) // shortcut: all of a stream's files stay till its end
    urls.clear()
  }
  return {
    // Whether it shows the page now; islands: where the host's pictures show on top.
    get on() {
      return on
    },
    get islands() {
      return [...own.keys()].some(mine) ? [] : islands
    },
    get width() {
      return page.width
    },
    take(f: ScreenFrame) {
      const mine = run
      line = line
        .then(() => (f.kind === SCREEN_FRAME.res ? file(f, mine) : content(f, mine)))
        // a page can say anything: what does not apply is no page
        .catch(() => mine === run && f.kind === SCREEN_FRAME.dom && o.differs())
        .then(() => mine === run && o.drew())
    },
    aim(p: { x: number; y: number }) {
      const at = on ? hit(p.x, p.y) : null,
        id = at ? idOf(at.e) : -1,
        b = at?.e.getBoundingClientRect()
      if (!at || !b?.width || !b.height || id <= 0) return
      const part = (v: number) => Math.min(Math.max(v, 0), 1)
      return { doc: docId, id, x: part((at.x - b.x) / b.width), y: part((at.y - b.y) / b.height) }
    },
    // The pointer is there: what a style shows for it. Returns the cursor.
    hover(p: { x: number; y: number }) {
      const e = on ? (hit(p.x, p.y)?.e ?? null) : null
      const path: Element[] = []
      for (let x = e; x; x = up(x)) path.push(x)
      for (const x of hovered) if (!path.includes(x)) x.classList.remove(':hover')
      for (const x of path) x.classList.add(':hover')
      hovered = path
      const cursor = (e && getComputedStyle(e).cursor.split(',').at(-1)!.trim()) || ''
      return cursor === 'auto' && overText(p) ? 'text' : cursor
    },
    // Scrolls here at once. Returns where to, for the host; none: nothing here scrolls by it.
    wheel(p: { x: number; y: number }, dx: number, dy: number) {
      const at = on ? (hit(p.x, p.y)?.e ?? null) : null,
        e = at && !keeps.has(at) && scroller(at, dx, dy)
      if (!e) return
      e.scrollBy({ left: dx * toPage(), top: dy * toPage(), behavior: 'instant' })
      moves(e, ++turn)
      hits.set(turn, at)
      return { doc: docId, id: idOf(e), x: e.scrollLeft, y: Math.max(0, e.scrollTop), n: turn }
    },
    begins(x: number, y: number, dy: number) {
      const at = hit(x, y)?.e ?? null
      // shortcut: a page that takes the finger by a listener alone scrolls here till the host's word; tell its areas when one matters
      for (let e = at; e; e = up(e)) if (/^(none|pan-x|pinch-zoom)$/.test(getComputedStyle(e).touchAction)) return false
      held = scroller(at, 0, -dy)
      speed = 0
      return !!held
    },
    stops() {
      if (!speed) return false
      speed = 0
      return true
    },
    by(dy: number) {
      if (held) roll(held, -dy * toPage())
    },
    end(v: number) {
      if (!held) return
      speed = Math.abs(v) < STOPS ? 0 : v * toPage()
      last = performance.now()
      if (speed) frame = requestAnimationFrame(fly)
      else (tell(held, true), (held = undefined))
    },
    off: () => (on = false),
    stop,
    close: () => (stop(), sized.disconnect()),
  }
}

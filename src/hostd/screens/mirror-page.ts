// What a page runs while a viewer draws its content: rrweb's recorder, in the page's own world, as it must see the
// sheets and the shadow roots that the page's scripts make. The page could find it and forge what it says: the viewer
// runs no script of it and loads nothing by itself, so a page can only spoil its own picture.
import RECORD from '../../../node_modules/@rrweb/record/umd/record.min.js' with { type: 'text' }

const REST_MS = 300, // no change for so long: the page rests
  BOXES = 300
// What a message to hostd begins with, in one JSON line; the event follows it as it is.
export interface Said {
  fresh?: true // a new document
  snap?: true // a full snapshot
  doc?: string // ScreenDom's, with a full snapshot
  files?: [token: string, url: string, css?: true][] // new ones; with snap: all
  fonts?: string[] // families of the host that the content names, likewise
  rest?: unknown // ScreenRest
  focus?: number // ScreenDom's
}
const code = (out: string, own: string, names: Record<string, string>) => `
  if (window !== top) return
  if (window[${JSON.stringify(own)}]) return void window[${JSON.stringify(own)}].snap()
  const send = window[${JSON.stringify(out)}], NAMES = new Map(Object.entries(${JSON.stringify(names)}))
  const { record } = (() => { const module = { exports: {} }, exports = module.exports; ${RECORD}
    ; return module.exports })()
  const mirror = record.mirror, doc = 'd' + Math.round(performance.timeOrigin).toString(36).slice(-5) + Math.random().toString(36).slice(2, 8)
  const files = new Map(), fonts = new Set(), shown = new WeakMap()
  let newFiles = [], newFonts = [], n = 0, fresh = true, whole = false, resting = 0, on = false
  const say = (head, event) => on && send(JSON.stringify(head) + '\\n' + (event ? JSON.stringify(event) : ''))

  // A file's token in place of its address.
  const file = (url, base = document.baseURI, css) => {
    if (!url || /^(data:|#)/.test(url)) return url
    let to
    try { to = new URL(url, base).href } catch { return '' }
    let x = files.get(to)
    if (!x) {
      x = [doc + '-' + ++n, to, ...(css ? [true] : [])]
      files.set(to, x)
      newFiles.push(x)
    }
    return 'duckdock-res:' + x[0]
  }
  const GENERIC = /^(system-ui|(ui-)?(sans-serif|serif|monospace)|cursive|fantasy)$/
  const own = () => new Set([...document.fonts].map((f) => f.family.replace(/^["']|["']$/g, '').toLowerCase()))
  const family = (list, web) => {
    if (list.trim().toLowerCase() === 'monospace') return list // else its smaller size goes
    let found = false
    const mapped = list.split(',').map((part) => {
      const [, lead, name, tail] = /^(\\s*)(.*?)(\\s*(?:!important)?\\s*)$/s.exec(part), key = name.replace(/^["']|["']$/g, '').toLowerCase()
      if (!key || /[()]|^(inherit|initial|unset|revert|revert-layer|emoji|math)$/.test(key) || web.has(key)) return (found ||= !!key, part)
      const f = NAMES.get(key)
      found ||= !!f
      if (f && !fonts.has(f)) { fonts.add(f); newFonts.push(f) }
      return lead + '"' + (f ? 'dd ' + f : 'dd none') + '"' + tail
    }).join(',')
    // none is there: the browser's last resort, by its name here
    const last = !found && NAMES.get('serif')
    if (!last) return mapped
    if (!fonts.has(last)) { fonts.add(last); newFonts.push(last) }
    return mapped.replace(/(\\s*!important)?\\s*$/, (end) => ', "dd ' + last + '"' + end)
  }
  const value = (prop, v, web) => {
    if (prop === 'font-family') return family(v, web)
    if (prop === 'font') {
      const m = /^(.*?[\\d.]+(?:px|r?em|%|pt|v[wh])(?:\\s*\\/\\s*[\\w.%]+)?\\s+)([^\\s].*)$/s.exec(v)
      return m && !m[2].includes('(') ? m[1] + family(m[2], web) : v
    }
    return v.split(',').some((x) => GENERIC.test(x.trim())) ? family(v, web) : v
  }
  const css = (text, base) => {
    if (typeof text !== 'string') return text
    text = text.replace(/url\\(\\s*(?:"([^"]*)"|'([^']*)'|([^)'"]*?))\\s*\\)/g, (_, a, b, c) => 'url("' + file(a ?? b ?? c, base) + '")')
    if (!NAMES.size) return text
    const web = own()
    // a face's own declaration names it: @font-face stays
    return text.replace(/(@font-face\\s*\\{[^}]*\\})|((?:^|[;{\\s])(font-family|font|--[\\w-]+)\\s*:\\s*)([^;{}]+)/gi, (all, face, head, prop, v) => face ?? head + value(prop.toLowerCase(), v, web))
  }
  const attrs = (id, tag, a) => {
    const e = mirror.getNode(id)
    if (typeof a.style === 'string') a.style = css(a.style)
    else if (a.style) {
      const web = own()
      for (const [k, v] of Object.entries(a.style)) {
        const f = (x) => (typeof x === 'string' ? value(k, x.replace(/url\\(\\s*["']?([^"')]*)["']?\\s*\\)/g, (_, u) => 'url("' + file(u) + '")'), k.startsWith('--') || k.startsWith('font') ? web : new Set()) : x)
        if (/^(font-family|font|--.*)$/.test(k) || String(v).includes('url(')) a.style[k] = Array.isArray(v) ? [f(v[0]), v[1]] : f(v)
      }
    }
    if (a._cssText) a._cssText = css(a._cssText)
    if (tag === 'iframe') delete a.srcdoc // a page of its own, with fields of its own
    // the recorder masks what a field holds now, not what its attribute says; a hidden one often holds a key
    if (tag === 'input' && typeof a.value === 'string') {
      const type = (e?.type ?? a.type ?? '').toLowerCase()
      if (type === 'hidden') a.value = ''
      else if (type === 'password' || e?.hasAttribute('data-rr-is-password')) a.value = '*'.repeat(a.value.length)
    }
    if (tag === 'img') {
      if (a.src || a.srcset) { const u = e?.currentSrc || a.src; a.src = file(u); if (e) shown.set(e, u) }
      delete a.srcset; delete a.sizes; delete a.loading
    } else if (tag === 'source') { delete a.srcset; delete a.src }
    else if (tag === 'image') { for (const k of ['href', 'xlink:href']) if (a[k]) a[k] = file(a[k]) }
    else if (tag === 'link') {
      if (a.href && !a._cssText) a.href = /\\bstylesheet\\b/i.test(a.rel ?? e?.rel ?? '') ? file(a.href, undefined, true) : ''
    } else if (tag === 'a' || tag === 'area') {
      // without an address it is no link: another colour, another cursor. The viewer goes nowhere, so any will do
      for (const k of ['href', 'xlink:href']) if (typeof a[k] === 'string') a[k] = 'duckdock-res:link'
    } else for (const k of ['src', 'poster', 'data', 'background']) if (typeof a[k] === 'string') a[k] = tag === 'input' || k === 'poster' || k === 'background' ? file(a[k]) : ''
  }
  const walk = (x, inStyle) => {
    if (x.type === 2) attrs(x.id, x.tagName, x.attributes)
    else if (x.type === 3 && inStyle) x.textContent = css(x.textContent)
    for (const c of x.childNodes ?? []) walk(c, x.tagName === 'style')
  }
  const rules = (list) => { for (const r of list ?? []) if (r.rule) r.rule = css(r.rule) }
  const clean = ({ type, data }) => {
    if (type === 2) return walk(data.node)
    if (type !== 3) return
    if (data.source === 0) {
      for (const a of data.adds) walk(a.node, mirror.getNode(a.parentId)?.nodeName === 'STYLE')
      for (const a of data.attributes) attrs(a.id, mirror.getNode(a.id)?.nodeName.toLowerCase(), a.attributes)
      for (const t of data.texts) if (mirror.getNode(t.id)?.parentNode?.nodeName === 'STYLE') t.value = css(t.value)
    } else if (data.source === 5) { if (mirror.getNode(data.id)?.type === 'hidden') data.text = '' }
    else if (data.source === 8) { rules(data.adds); for (const k of ['replace', 'replaceSync']) if (data[k]) data[k] = css(data[k]) }
    else if (data.source === 13 && data.set) data.set.value = value(data.set.property, css(data.set.value), own())
    else if (data.source === 15) for (const s of data.styles ?? []) rules(s.rules)
    else if (data.source === 10 && !data.buffer) data.fontSource = css(data.fontSource)
  }

  const box = (e) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 10) / 10) }
  const rest = () => {
    const boxes = [], scrolls = [], islands = [], w = innerWidth, h = innerHeight
    const look = (root) => {
      for (const e of root.querySelectorAll('*')) {
        const id = mirror.getId(e)
        if (id <= 0) continue
        if (e === document.scrollingElement || e.scrollTop || e.scrollLeft) scrolls.push([id, e.scrollLeft, e.scrollTop])
        const b = box(e)
        if (b[2] && b[3] && b[0] < w && b[1] < h && b[0] + b[2] > 0 && b[1] + b[3] > 0) {
          boxes.push([id, ...b])
          if (/^(CANVAS|VIDEO|OBJECT|EMBED|IFRAME)$/.test(e.nodeName)) islands.push({ x: b[0], y: b[1], width: b[2], height: b[3] })
        }
        if (e.shadowRoot) look(e.shadowRoot)
      }
    }
    look(document)
    const step = Math.ceil(boxes.length / ${BOXES})
    say({ rest: { boxes: boxes.filter((_, i) => i % step === 0), scrolls, islands } })
  }
  const stirred = () => { if (!on) return; clearTimeout(resting); resting = setTimeout(rest, ${REST_MS}) }
  const emit = (event) => {
    if (event.type === 0 || event.type === 1) return
    clean(event)
    const head = {}
    if (event.type === 4 || event.type === 2) { head.snap = true; if (fresh) head.fresh = true }
    if (event.type === 2) { head.doc = doc; family('serif,arial,monospace', new Set()); newFiles = whole ? [...files.values()] : newFiles; newFonts = whole ? [...fonts] : newFonts; fresh = whole = false }
    if (newFiles.length) head.files = newFiles
    if (newFonts.length) head.fonts = newFonts
    newFiles = []; newFonts = []
    say(head, event)
    if (event.type === 2) { focus(); grows.disconnect(); grows.observe(document.documentElement) }
    stirred()
  }
  // A picture that came late, or another of its sizes: no attribute tells it.
  addEventListener('load', ({ target: e }) => {
    if (e.nodeName !== 'IMG' || mirror.getId(e) <= 0 || shown.get(e) === e.currentSrc) return void stirred()
    emit({ type: 3, timestamp: Date.now(), data: { source: 0, texts: [], removes: [], adds: [], attributes: [{ id: mirror.getId(e), attributes: { src: e.currentSrc } }] } })
  }, true)
  // back from the browser's cache of whole pages: no new document runs this
  addEventListener('pageshow', (e) => { if (e.persisted && stop) { fresh = whole = true; record.takeFullSnapshot() } })
  const focus = () => {
    let e = document.activeElement
    while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement
    say({ focus: e && e !== document.body ? Math.max(0, mirror.getId(e)) : 0 })
  }
  addEventListener('focusin', focus, true)
  addEventListener('focusout', () => setTimeout(focus), true)
  // what moves the page with no change of its content
  const grows = new ResizeObserver(stirred)
  document.fonts.addEventListener('loadingdone', stirred)
  // A viewer scrolls by itself: its wheel is for the page's own listeners, and must not scroll here once more.
  let holds = false, wheel, taken
  const last = (e) => { if (holds) { taken = e.defaultPrevented; e.preventDefault() } }
  const lastly = () => { removeEventListener('wheel', last); addEventListener('wheel', last, { passive: false }) }
  lastly() // from the start: with no such listener Chrome scrolls before it asks
  addEventListener('wheel', (e) => { wheel = e; taken = undefined; lastly(); stirred() }, { capture: true, passive: true })
  let stop
  const start = () => { on = fresh = whole = true; stop = record({ emit, collectFonts: true, recordAfter: 'DOMContentLoaded', maskInputOptions: { password: true }, sampling: { mousemove: false, mouseInteraction: false, scroll: 50, media: 1e9 } }) }
  const at = (x, y) => { let e = document.elementFromPoint(x, y); for (let i; (i = e?.shadowRoot?.elementFromPoint(x, y)) && i !== e;) e = i; return e }
  Object.defineProperty(window, ${JSON.stringify(own)}, { value: {
    css,
    snap() { if (!stop) return start(); whole = true; record.takeFullSnapshot() },
    stop() { stop?.(); stop = undefined; on = false; clearTimeout(resting) },
    hold(of) { wheel = undefined; return holds = of === doc },
    scroll(of, id, left, top) {
      const n = of === doc && mirror.getNode(id), e = n && n.nodeType === 9 ? n.scrollingElement : n
      const kept = holds && !!(taken ?? wheel?.defaultPrevented)
      holds = false; wheel = taken = undefined
      if (!e || !e.scrollTo) return null
      if (!kept) e.scrollTo({ left: left ?? e.scrollLeft, top, behavior: 'instant' })
      stirred()
      return [e.scrollLeft, e.scrollTop, kept]
    },
    // Where a place in an element is now; null: it is gone, or of another document.
    find(of, id, fx, fy, x, y) {
      const e = of === doc && mirror.getNode(id)
      if (!e || !e.isConnected) return null
      const near = at(x, y)
      if (near && e.contains(near)) return { x, y }
      const b = e.getBoundingClientRect(), to = { x: b.x + b.width * fx, y: b.y + b.height * fy }, there = at(to.x, to.y)
      // what is around it there: it takes no pointer itself, for the viewer too
      return there && (e.contains(there) || there.contains(e)) ? to : null
    },
  } })
  start()
`
export const mirrorCode = (...a: Parameters<typeof code>) => `(() => {${code(...a)}})()`

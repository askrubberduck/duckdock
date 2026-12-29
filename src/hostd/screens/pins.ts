// The elements of a page that the human comments on (ScreenSpot), and where each stands now, over CDP. An element is
// named by all that tells it apart, so that a pin finds it after a reload; one that cannot be told for sure is gone.
import {
  PAGE_DATA,
  type ScreenAt,
  type ScreenPin,
  type ScreenPins,
  type ScreenRect,
  type ScreenSpot,
} from '../../protocol.ts'
import { screenPin } from '../../schema/params/screen.ts'
import { parse } from '../../schema/settings.ts'

const QUOTE_MAX = 2000, // artifact.comment's quote
  LABEL_MAX = 60
const wordCut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, s.lastIndexOf(' ', n) + 1).trim()}…`)
// On one line, cut at a word: half a secret would pass redact.
export const cutWords = (s: string, n: number) => {
  const line = s.replace(/\s+/g, ' ').trim()
  return line.length <= n ? line : line.slice(0, line.lastIndexOf(' ', n) + 1).trim()
}

// In the page's isolated world (screens/web.ts IN_PAGE). Places are the picture's: the page's own zoom is counted in.
// A text is cut at a word: half a secret would pass redact.
export const PINS_IN_PAGE = `{
  const cut = (s, n) => {
    s = (s ?? '').replace(/\\s+/g, ' ').trim()
    return s.length <= n ? s : s.slice(0, s.lastIndexOf(' ', n) + 1).trim()
  }
  const INPUTS = { checkbox: 'checkbox', radio: 'radio', range: 'slider', button: 'button', submit: 'button', reset: 'button', image: 'button', search: 'searchbox', number: 'spinbutton' }
  const ROLES = { button: 'button', select: 'combobox', textarea: 'textbox', img: 'image', nav: 'navigation', main: 'main', form: 'form', table: 'table', ul: 'list', ol: 'list', li: 'listitem' }
  const tag = (e) => e.localName
  const role = (e) => cut(e.getAttribute('role'), 40) || (tag(e) === 'a' ? (e.hasAttribute('href') ? 'link' : '') : tag(e) === 'input' ? INPUTS[e.getAttribute('type')] ?? 'textbox' : /^h[1-6]$/.test(tag(e)) ? 'heading' : ROLES[tag(e)] ?? '')
  const text = (e) => (e.matches('input, textarea, select, script, style') ? '' : cut(e.textContent, 200))
  const NAMED = /^(button|link|heading|tab|option|menuitem|checkbox|radio|switch|listitem)$/
  const name = (e) => cut(
    e.getAttribute('aria-label') || (e.getAttribute('aria-labelledby') ?? '').split(/\\s+/).map((id) => id && e.getRootNode().getElementById?.(id)?.textContent).filter(Boolean).join(' ')
    || e.labels?.[0]?.textContent || e.getAttribute('alt') || (tag(e) === 'input' && /^(button|submit|reset)$/.test(e.type) && e.value) || (NAMED.test(role(e)) && e.textContent) || e.getAttribute('placeholder') || e.getAttribute('title'), 200)
  const testid = (e) => cut(e.getAttribute('data-testid') ?? e.getAttribute('data-test-id'), 200)
  // by the attribute: a form's own id may be hidden by its field of that name. Some are made anew by each load.
  const id = (e) => ((v) => (/^[:_«]|^(radix|headlessui|react-aria)/.test(v) ? '' : cut(v, 200)))(e.getAttribute('id') ?? '')
  const like = (e) => [...(e.parentNode?.children ?? [])].filter((x) => tag(x) === tag(e))
  // The way to it, and how many of its kind stand beside each step: a list that lost a row leads elsewhere.
  const way = (e) => {
    const css = [], kin = []
    for (; e && e !== document.documentElement; ) {
      const all = like(e)
      css.unshift(CSS.escape(tag(e)) + (all.length > 1 ? ':nth-of-type(' + (all.indexOf(e) + 1) + ')' : ''))
      kin.unshift(all.length)
      if (e.parentElement) e = e.parentElement
      else if (e.getRootNode().host) (css.unshift('>>>'), (e = e.getRootNode().host))
      else break
    }
    return { css: css.join(' > ').replaceAll(' > >>> > ', ' >>> '), kin: kin.join('.') }
  }
  const along = (css) => {
    let e = document.documentElement, among = e.children
    for (const step of css.split(' '))
      if (step === '>') among = e.children
      else if (step === '>>>') among = e.shadowRoot?.children ?? []
      else if (!(e = [...among].find((x) => x.matches(step)))) return null
    return e
  }
  const SAME = {
    testid: (e, p) => testid(e) === p.testid,
    id: (e, p) => id(e) === p.id,
    name: (e, p) => tag(e) === p.tag && role(e) === (p.role ?? '') && name(e) === p.name,
    text: (e, p) => tag(e) === p.tag && text(e) === p.text,
  }
  const AMONG = { testid: () => '[data-testid], [data-test-id]', id: () => '[id]', name: (p) => CSS.escape(p.tag), text: (p) => CSS.escape(p.tag) }
  const all = (by, p) => [...document.querySelectorAll(AMONG[by](p))].filter((e) => SAME[by](e, p))
  // Never against the id that it was picked with: another one's name or place may be the same.
  const may = (e, p) => (!p.testid || SAME.testid(e, p)) && (!p.only.includes('id') || SAME.id(e, p))
  const placed = (e, p) => ((w) => w.css === p.css && w.kin === p.kin)(way(e))
  const said = (e) => name(e) + ' | ' + text(e)
  // only: what told it apart when it was picked. Its place on the page is the last word.
  const find = (p) => {
    for (const by of p.only) {
      const es = all(by, p)
      if (es.length === 1) return may(es[0], p) ? { e: es[0], by } : null
    }
    const e = along(p.css)
    return e && placed(e, p) && may(e, p) ? { e, by: '' } : null
  }
  const zoom = () => visualViewport ?? { scale: 1, offsetLeft: 0, offsetTop: 0 }
  const shown = (r, part) => {
    const z = zoom()
    return { x: (r.x + (part?.x ?? 0) - z.offsetLeft) * z.scale, y: (r.y + (part?.y ?? 0) - z.offsetTop) * z.scale, width: (part?.width ?? r.width) * z.scale, height: (part?.height ?? r.height) * z.scale }
  }
  const STYLES = ['display', 'position', 'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'margin', 'padding', 'gap', 'border', 'border-radius', 'width', 'height']
  const at = (x, y, width, height) => {
    const z = zoom(), px = x / z.scale + z.offsetLeft, py = y / z.scale + z.offsetTop
    const w = width / z.scale, h = height / z.scale
    let e = document.elementFromPoint(px + w / 2, py + h / 2)
    for (let in_; (in_ = e?.shadowRoot?.elementFromPoint(px + w / 2, py + h / 2)) && in_ !== e; ) e = in_
    if (e === document.documentElement) e = document.body
    if (!e) return null
    let part
    if (width) {
      const holds = (r) => r.x <= px && r.y <= py && r.right >= px + w && r.bottom >= py + h
      while (e.parentElement && !holds(e.getBoundingClientRect())) e = e.parentElement
      const r = e.getBoundingClientRect()
      part = { x: px - r.x, y: py - r.y, width: w, height: h }
    }
    const p = { tag: cut(tag(e), 60), testid: testid(e), id: id(e), role: role(e), name: name(e), text: text(e), ...way(e) }
    for (const k of Object.keys(p)) if (!p[k]) delete p[k]
    p.only = Object.keys(SAME).filter((by) => p[by] && ((es) => es.length === 1 && es[0] === e)(all(by, p))) // e may be in a shadow root
    if (part) p.part = part
    const style = getComputedStyle(e)
    return { pin: p, rect: shown(e.getBoundingClientRect(), part), styles: Object.fromEntries(STYLES.map((k) => [k, style.getPropertyValue(k)]).filter(([, v]) => v)) }
  }
  // A page may make another element of the same node: what it was found by must still hold.
  const still = (h, p) => {
    const e = h.node.deref()
    return e?.isConnected && may(e, p) && (h.by ? SAME[h.by](e, p) : h.said === said(e) || placed(e, p)) ? e : null
  }
  // A search reads the whole page: SPEND ms of them at once, then a rest of ten times that. A gone one is looked for
  // again after AGAIN. late: some wait for their turn.
  const held = new Map(), tried = new Map(), SPEND = 20, AGAIN = 1000
  let rested = 0
  const pins = (list) => {
    const places = {}, seek = []
    let late = false
    const safe = (f) => { try { return f() } catch { return null } }
    for (const { id, pin } of JSON.parse(list)) {
      const h = held.get(id), e = h && safe(() => still(h, pin))
      if (e) places[id] = shown(e.getBoundingClientRect(), pin.part)
      else {
        held.delete(id)
        if (tried.has(id)) places[id] = null
        seek.push({ id, pin })
      }
    }
    const from = performance.now()
    let now = from
    for (const { id, pin } of seek.sort((a, b) => (tried.get(a.id) ?? 0) - (tried.get(b.id) ?? 0))) {
      if (now < rested || now - from > SPEND || now - (tried.get(id) ?? -AGAIN) < AGAIN) {
        late = true
        continue
      }
      const f = safe(() => find(pin))
      if (f) (held.set(id, { node: new WeakRef(f.e), by: f.by, said: said(f.e) }), tried.delete(id))
      now = performance.now()
      if (!f) tried.set(id, now)
      places[id] = f && shown(f.e.getBoundingClientRect(), pin.part)
    }
    if (now - from > SPEND) rested = now + (now - from) * 10
    return { places, late }
  }
  globalThis.duckdockPins = { at, pins }
}`

// The React component that made the element, if the page tells: only its own world knows it.
const COMPONENT = `(x, y) => {
  let e = document.elementFromPoint(x + (visualViewport?.offsetLeft ?? 0), y + (visualViewport?.offsetTop ?? 0))
  for (let i; (i = e?.shadowRoot?.elementFromPoint(x, y)) && i !== e; ) e = i
  const key = e && Object.keys(e).find((k) => k.startsWith('__reactFiber$'))
  for (let f = key && e[key]; f; f = f.return) {
    const t = f.type?.render ?? f.type?.type ?? f.type, name = typeof t === 'function' && (t.displayName || t.name)
    if (name) return String(name).slice(0, 80)
  }
  return ''
}`

type Found = { pin: ScreenPin; rect: ScreenRect; styles: Record<string, string> }
const round = (r: ScreenRect) => ({
  x: Math.round(r.x),
  y: Math.round(r.y),
  width: Math.round(r.width),
  height: Math.round(r.height),
})

// What the human is shown of an element, and its quote for the agent: data is what the page or the app says of it.
export function spotOf(
  pin: ScreenPin,
  at: ScreenRect,
  { styles, ...told }: Record<string, unknown>,
  size: { width: number; height: number; touch?: boolean },
): NonNullable<ScreenSpot['found']> {
  const rect = round(at),
    what = pin.name ?? (pin.text && pin.text.length <= LABEL_MAX ? pin.text : ''), // a longer one is of many elements
    label = `${pin.role ?? pin.tag}${what ? ` «${wordCut(what, LABEL_MAX)}»` : ''}`
  const data: Record<string, unknown> = {
    ...told,
    screen: `${size.width}×${size.height}${size.touch === false ? '' : ' touch'}`,
    box: rect,
    ...(pin.part && { area: 'the human marked a part of the element' }),
    styles,
  }
  // one line of JSON: the page's text cannot pass for the human's
  const said = () => `${label}\n${PAGE_DATA} ${JSON.stringify(data)}`
  for (const k of ['css', 'styles', 'text', 'component']) if (said().length > QUOTE_MAX) delete data[k] // whole or not at all: half a secret would pass redact
  return {
    pin,
    rect,
    label,
    tip: `${label} · ${rect.width}×${rect.height}${told.component ? ` · ${String(told.component)}` : ''}`,
    quote: said(),
  }
}

export function createPins(o: {
  call: <R>(method: string, params?: object) => Promise<R>
  world: () => number | undefined // the page's isolated one
}) {
  const inPage = async <R>(call: string, ...args: (string | number)[]) => {
    const context = o.world()
    if (context === undefined) return
    const r = await o
      .call<{ result: { value?: R } }>('Runtime.callFunctionOn', {
        functionDeclaration: `(...a) => duckdockPins.${call}(...a)`,
        executionContextId: context,
        arguments: args.map((value) => ({ value })),
        returnByValue: true,
      })
      .catch(() => undefined) // the page went
    return r?.result.value ?? undefined
  }
  return {
    async at(
      { x, y, width = 0, height = 0 }: Omit<ScreenAt, 'do' | 'n'>,
      size: { width: number; height: number; touch: boolean; scale: number },
    ): Promise<ScreenSpot['found']> {
      const [f, by] = await Promise.all([
        inPage<Found>('at', x, y, width, height),
        width
          ? undefined
          : o
              .call<{ result: { value?: unknown } }>('Runtime.evaluate', {
                expression: `(${COMPONENT})(${x / size.scale}, ${y / size.scale})`,
                returnByValue: true,
              })
              .catch(() => undefined),
      ])
      if (!f) return
      const pin = parse(screenPin, f.pin, ''),
        component = typeof by?.result.value === 'string' ? by.result.value.slice(0, 80) : ''
      const { tag, role, testid, id, name, text, css } = pin
      return spotOf(
        pin,
        f.rect,
        {
          css,
          tag,
          role,
          testid,
          id,
          name,
          ...(text !== name && { text }),
          ...(component && { component }),
          styles: f.styles,
        },
        size,
      )
    },
    // late: not all were looked for yet
    pins: async (
      list: { id: string; pin: ScreenPin }[],
    ): Promise<{ places: ScreenPins; late: boolean } | undefined> => {
      const r = await inPage<{ places: ScreenPins; late: boolean }>('pins', JSON.stringify(list))
      return (
        r && {
          late: r.late,
          places: Object.fromEntries(Object.entries(r.places).map(([id, x]) => [id, x && round(x)])),
        }
      )
    },
  }
}

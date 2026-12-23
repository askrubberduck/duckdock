import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** @jsxImportSource react */
// The phone's tests' harness (phone.test, phone-layout.test): a screen's hooks in OpenTUI's test renderer at a width,
// its React tree kept to read, press and render to HTML.
import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { createMockClient, mockTickets } from '../client/mock.ts'
import { loadPrs, loadTickets, state } from '../client/store.ts'
import { asProjectId } from '../ids.ts'
import { all } from './factory-harness.tsx'
import { fakeDocument } from './fake-dom.ts'
import { WIDE } from './phone.tsx'
import { frameOf, place, placePop, stretchW } from './ui/menu.tsx'
import { Work } from './work.tsx'

fakeDocument()
export const width = (w: number) => void ((globalThis as any).innerWidth = w)
export const text = (n: ReactNode): string =>
  typeof n === 'string' || typeof n === 'number'
    ? String(n)
    : Array.isArray(n)
      ? n.map(text).join('')
      : isValidElement(n)
        ? text((n.props as any).children)
        : ''
export const html = (e: ReactNode) => renderToStaticMarkup(e as ReactElement)

// A component's hooks under a Host; its tree kept to read. A component it returns (Work's item page) runs as one.
function Probe({ f, p }: { f: (p: object) => ReactNode; p: object }) {
  kept = f(p)
  return <text>page</text>
}
let kept: ReactNode
export async function host(render: () => ReactNode) {
  let el: ReactNode,
    redraw = () => {}
  function Host() {
    const [, bump] = useState(0)
    redraw = () => bump((n) => n + 1)
    const r = render()
    if (isValidElement(r) && typeof r.type === 'function')
      return (
        (el = null),
        (
          <Probe
            key={r.key}
            f={r.type as never}
            p={r.props as object}
          />
        )
      )
    el = r
    return <text>x</text>
  }
  const tree = () => el ?? kept
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(60)
      redraw()
      await r.renderOnce()
    })
  await settle()
  return {
    el: tree,
    find: (f: (e: ReactElement<any>) => boolean) => all(tree()).filter(f),
    settle,
    done: () => r.renderer.destroy(),
  }
}

// The long fixtures (DD-70): every title 200 chars with no break, every branch (and PR head) 120, every body ending in a
// wide code block. A branch keeps its prefix, so its ticket key still reads.
const LONG: Record<string, (s: string) => string> = {
  title: (s) => s.replace(/[\s-]/g, '_').padEnd(200, 'x'),
  branch: (s) => s.padEnd(120, 'x'),
  head: (s) => s.padEnd(120, 'x'),
  body: (s) => `${s}\n\n\`\`\`ts\nconst wide = "${'w'.repeat(300)}";\n\`\`\``,
}
export function stretch<T>(x: T): T {
  if (Array.isArray(x)) return x.map(stretch) as T
  if (!x || typeof x !== 'object' || Object.getPrototypeOf(x) !== Object.prototype) return x
  return Object.fromEntries(
    Object.entries(x).map(([k, v]) => [k, typeof v === 'string' && LONG[k] ? LONG[k](v) : stretch(v)]),
  ) as T
}
// Settings' serve ops beside call: dock.json (dock.get) as none, and no updates.
export const noDock = { getDock: async () => ({ dock: {} }), on: () => () => {} }
// The mock client, stretched (long) or not: its hosts in state, its calls' and tickets' answers.
export function mockClient(long = false) {
  const mock = createMockClient(),
    tk = mockTickets(),
    f = long ? stretch : <T,>(x: T) => x
  state.hosts = f(mock.hosts())
  return {
    tickets: {
      ...tk,
      list: async (o?: string, q?: string) => f(await tk.list(o, q)),
      view: async (k: string) => f(await tk.view(k)),
    },
    call: (async (...a: Parameters<typeof mock.call>) => f(await mock.call(...a))) as typeof mock.call,
    on: mock.on, // the mock's pushes: the factory lists follow them (factory-reads.ts)
  }
}

// tickets: the client's ticket calls in place of the mock's (a test's spies); long: the long fixtures.
export async function board(item?: string, tickets: object = {}, long = false) {
  const m = mockClient(long)
  await loadPrs(m, 'local', asProjectId('p1'))
  const listed = await m.tickets.list()
  for (const h of state.hosts)
    for (const p of h.projects) if (p.approvedOrigin) await loadTickets(async () => listed, p.approvedOrigin)
  const client = {
    tickets: { ...m.tickets, config: async () => ({ repos: {} }), ...tickets },
    call: m.call,
    on: m.on,
  } as never
  let open = item
  return host(() =>
    Work({
      client,
      item: open,
      setItem: (k) => void (open = k),
      close() {},
      openChat() {},
      start() {},
      factory() {},
      archive: async () => {},
      confirm() {},
      menu: { on: () => ({}), dots: () => null, at() {} },
    }),
  )
}

// Screens measured (phone- and desktop-layout tests): each rendered into a frame (the phone's 390×844 unless o says) under
// the app's style.css, laid out by headless Chrome (CHROME, else the usual install paths), and per selector each match's
// box, scroll width and computed grid columns read back with the page's scroll width and the scrollers scrolling
// sideways. One Chrome for all the frames.
const CHROME = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ...['google-chrome', 'chromium', 'chromium-browser'].map((x) => Bun.which(x)),
].find((x): x is string => !!x && existsSync(x))
const CSS = `file://${join(import.meta.dir, 'style.css')}`
export type Box = {
  x: number
  y: number
  w: number
  h: number
  sw: number
  cw: number
  cols: string
  gap: string
  display: string
}
// A control a frame shows, with every scroller at its start and again at its end (scrolled or clipped out: not there):
// its box as its scrollers and clips cut it, in the tab or status bar, and what its centre's hit-test lands on when not
// itself ('' itself, 'nothing' off the screen, an invisible layer that still takes the tap).
export type Control = {
  name: string
  x: number
  y: number
  w: number
  h: number
  bar: boolean
  tw: number // its whole box, or its label's: the target a finger has
  th: number
  over: boolean // in a bar, or a layer that reaches past the band's top: bounded by the screen's edge
  cover: string
  clip?: string // cut out of sight by this ancestor, which does not scroll
}
// band: the bottom band's top (the visible tab bar's, else the status bar's, else the keyboard's or the frame's bottom);
// banded: a bar or the keyboard makes it, not the frame's edge; edge: the screen's bottom the layers see (the keyboard's
// top while it is up); kb: it is.
export type Frame = {
  iw: number
  ih: number
  sw: number
  wide: string[]
  boxes: Record<string, Box[]>
  controls: Control[]
  band: number
  banded: boolean
  edge: number
  kb: boolean
  layers: Layer[]
}
// A visible layer's or popover's box, in whatever form the frame gives it; under: it keeps above the band (the app, the
// settings screen, a popover), else it may cover the band down to the screen's edge.
export type Layer = { name: string; top: number; bottom: number; under: boolean }
// The notch's and home bar's insets, as the --safe-* vars style.css's :root reads env(safe-area-inset-*) into.
export type Safe = { t: number; r: number; b: number; l: number }
// A frame: its size, html.phone or html.tablet, its insets, the keyboard up (kb: the visual viewport's height, html.kb and
// --vvh as phone.tsx phoneDoc sets them).
export type Device = { w: number; h: number; phone?: boolean; tablet?: boolean; safe?: Safe; kb?: number }
const PORTRAIT: Safe = { t: 59, r: 0, b: 34, l: 0 },
  LANDSCAPE: Safe = { t: 0, r: 59, b: 21, l: 59 },
  IPAD: Safe = { t: 24, r: 0, b: 20, l: 0 }
const phone = (w: number, h: number, kb = false): Device => ({
  w,
  h,
  phone: true,
  safe: w < h ? PORTRAIT : LANDSCAPE,
  ...(kb && { kb: Math.round(h * 0.45) }), // 380 of the 844, as the Kb frames
})
export const PHONES: Record<string, Device> = Object.fromEntries(
  [
    [320, 568],
    [375, 667],
    [390, 844],
    [430, 932],
    [844, 390],
    [932, 430],
  ].flatMap(([w, h]) => [[`${w}x${h}`, phone(w!, h!)], ...(w! < h! ? [[`${w}x${h}kb`, phone(w!, h!, true)]] : [])]),
)
export const TABLETS: Record<string, Device> = Object.fromEntries(
  [
    [768, 1024],
    [820, 1180],
    [1024, 768],
    [1180, 820],
    [1366, 1024],
  ].flatMap(([w, h]) => {
    const pad: Device = { w: w!, h: h!, phone: false, tablet: true, safe: IPAD }
    return [
      [`${w}x${h}`, pad],
      [`${w}x${h}kb`, { ...pad, kb: h! - 320 }], // the iPad's keyboard: 320
    ]
  }),
)
// The layers that cover the whole screen (position: fixed from the top edge): each pads the edges its box touches
// (style.css's frame).
const FULL_SCREEN = ['.app', '.settings-screen', '.pair-screen', '.modal-bg', '.lightbox', '.ff-met', '.ff-drawer']
// What covers a control under it, so that it does not count: a full-screen layer, a tablet's drawers and scrim, a
// popover.
const COVERS = [...FULL_SCREEN.slice(1), '.drawer-scrim', 'aside.right', '.l-open > .side', '.pop'].join()
// What the app renders into document.body (ui.tsx's InBody): a server render has it inline. A Popover stays where
// it is rendered (slash.tsx's), as in the app; Menu's portal is no fixture's.
const PORTALED = '.ff-drawer'

export async function layout(
  selectors: string[],
  screens: Record<string, string | ({ body: string } & Partial<Device>)>,
  o: Device = { w: 390, h: 844, phone: true },
): Promise<Record<string, Frame>> {
  if (!CHROME) throw new Error('the layout tests need Chrome or Chromium: set CHROME to its binary')
  const frame = (body: string, d: Device) => {
    const cls = [d.phone && 'phone', d.tablet && 'tablet', d.tablet && d.w < WIDE && 'slim', d.kb && 'kb'] // as phoneDoc
      .filter(Boolean)
      .join(' ')
    const vars = [
      ...(d.kb ? [`--vvh: ${d.kb}px`] : []),
      ...Object.entries(d.safe ?? {}).map(([s, v]) => `--safe-${s}: ${v}px`),
    ].join('; ')
    return `<!doctype html><html class="${cls}"${vars ? ` style="${vars}"` : ''} data-theme="dark"><head><meta charset="utf-8"><link rel="stylesheet" href="${CSS}"><style>*, ::before, ::after { animation: none !important; transition: none !important }</style></head><body><div id="root">${body}</div></body></html>`
  }
  const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const page = `<!doctype html><html><body>${Object.entries(screens)
    .map(([k, s]) => {
      const { body, ...d }: { body: string } & Device = typeof s === 'string' ? { ...o, body: s } : { ...o, ...s }
      // a phone frame's key ending in Kb: the keyboard up, 380 px of the 844 left
      if (d.phone && d.kb === undefined && k.endsWith('Kb')) d.kb = 380
      return `<iframe data-k="${k}" width="${d.w}" height="${d.h}" srcdoc="${esc(frame(body, d))}"></iframe>`
    })
    .join('')}<pre id="out"></pre>
<script>${frameOf}
const stretchW = ${stretchW}
${place}
${placePop}
addEventListener("load", () => { const out = {}; const sel = ${JSON.stringify(selectors)}, over = ${JSON.stringify(COVERS)}, layers = ${JSON.stringify(FULL_SCREEN.join())}, screens = ${JSON.stringify(FULL_SCREEN.slice(1).join())};
  const desc = (e) => e.tagName.toLowerCase() + (typeof e.className === "string" && e.className.trim() ? "." + e.className.trim().split(/\\s+/)[0] : "")
    + ' "' + (e.getAttribute("aria-label") || e.textContent || e.getAttribute("placeholder") || "").trim().slice(0, 24) + '"';
  for (const f of document.querySelectorAll("iframe")) { const d = f.contentDocument, w = d.defaultView, boxes = {};
    for (const p of d.querySelectorAll(".pop")) { // a popover at its anchor (its parent's box), as menu.tsx places it
      const a = p.parentElement.getBoundingClientRect();
      if (p.dataset.stretch) p.style.width = stretchW(a.width, w) + "px";
      placePop(p, a, p.dataset.side || "down", w); }
    for (const e of d.querySelectorAll(${JSON.stringify(PORTALED)})) d.body.append(e); // in body, as the app portals them
    const shown = (e) => e && e.getClientRects().length && w.getComputedStyle(e).visibility !== "hidden";
    // seen: not made transparent or hidden (a layer so still takes the taps under it: an island)
    const seen = (e) => { for (let p = e; p && p !== d.documentElement; p = p.parentElement) if (w.getComputedStyle(p).opacity === "0") return false; return w.getComputedStyle(e).visibility !== "hidden"; };
    const bar = shown(d.querySelector(".statusbar")) ? d.querySelector(".statusbar") : null;
    const kb = d.documentElement.classList.contains("kb"), vvh = kb ? parseFloat(w.getComputedStyle(d.documentElement).getPropertyValue("--vvh")) : w.innerHeight;
    const band = Math.min(bar ? bar.getBoundingClientRect().top : w.innerHeight, vvh);
    const scrolls = (p) => /auto|scroll/.test(w.getComputedStyle(p).overflowX + w.getComputedStyle(p).overflowY);
    const under = (at, e) => { let head = at, s;
      while (head !== d.body && w.getComputedStyle(head).position !== "sticky") head = head.parentElement;
      for (s = head.parentElement; s && s !== d.body && !scrolls(s); ) s = s.parentElement;
      return head !== d.body && !!s && s !== d.body && s.contains(e) && !head.contains(e); };
    const measure = () => [...d.querySelectorAll("button, a[href], input:not([type=hidden]), textarea, select, [role=button], [role=option], [role=tab], [role=menuitem], [role=menuitemradio], [role=radio], [role=switch]")].flatMap((e) => {
      const r = e.getBoundingClientRect(), cx = r.x + r.width / 2, cy = r.y + r.height / 2;
      if (!r.width || !r.height || w.getComputedStyle(e).visibility === "hidden") return [];
      let [x0, y0, x1, y1] = [r.left, r.top, r.right, r.bottom];
      // its touch area: a pseudo box around it (style.css: the chat's and the composer's ::after, a switch's ::before), cut by what clips it
      let [ax0, ay0, ax1, ay1] = [r.left, r.top, r.right, r.bottom];
      for (const ps of ["::before", "::after"]) { const c = w.getComputedStyle(e, ps);
        if (c.content !== "none" && c.position === "absolute" && c.inset !== "auto") { // its own size, not its inset: a width of its own wins over the inset
          const x = r.left + e.clientLeft + (parseFloat(c.left) || 0), y = r.top + e.clientTop + (parseFloat(c.top) || 0);
          [ax0, ay0, ax1, ay1] = [Math.min(ax0, x), Math.min(ay0, y), Math.max(ax1, x + (parseFloat(c.width) || 0)), Math.max(ay1, y + (parseFloat(c.height) || 0))]; } }
      // up to the first fixed box: what is outside it clips nothing of it (one that does is caught by the hit-test below)
      for (let c = e, p = e.parentElement; p && p !== d.body && w.getComputedStyle(c).position !== "fixed"; c = p, p = p.parentElement) { const s = w.getComputedStyle(p);
        if (s.overflowX === "visible" && s.overflowY === "visible") continue;
        const b = p.getBoundingClientRect(), scroller = scrolls(p) && (p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1);
        const q = { left: b.left + p.clientLeft, top: b.top + p.clientTop, right: b.left + p.clientLeft + p.clientWidth, bottom: b.top + p.clientTop + p.clientHeight }; // what it clips to: its padding box, half-open (a hit-test on its border or far edge lands outside)
        if (cx < q.left || cx >= q.right || cy < q.top || cy >= q.bottom) // scrolled out; else clipped out, for good
          return scroller ? [] : [{ name: desc(e), x: r.x, y: r.y, w: r.width, h: r.height, tw: r.width, th: r.height, bar: false, over: false, cover: "", clip: desc(p) }];
        if (scroller) [x0, y0, x1, y1] = [Math.max(x0, q.left), Math.max(y0, q.top), Math.min(x1, q.right), Math.min(y1, q.bottom)]; // what a scroller shows of it; a clip's cut stays out of reach
        if (!scroller) [ax0, ay0, ax1, ay1] = [Math.max(ax0, q.left), Math.max(ay0, q.top), Math.min(ax1, q.right), Math.min(ay1, q.bottom)]; } // a scroller scrolls it into reach
      const at = d.elementFromPoint(cx, cy), own = at && (e.contains(at) || e.closest("label")?.contains(at)); // a label's own box taps its input
      const layer = !own && at && seen(at) && at.closest(over);
      // behind a screen or dialog on top of it; a full-screen layer's own control only behind another layer or a popover
      const room = e.closest(screens);
      if (layer && !layer.contains(e) && (!room || at.closest(screens + ", .pop"))) return [];
      if (!own && at && under(at, e)) return []; // scrolled under its scroller's sticky head
      const bar = !!e.closest(".statusbar"), mine = e.closest(layers); // a popover is no layer: it keeps above the band
      const hit = e.closest("label")?.getBoundingClientRect() ?? r; // a label taps its input: its box the target
      return [{ name: desc(e), x: x0, y: y0, w: x1 - x0, h: y1 - y0, tw: Math.max(r.width, ax1 - ax0, hit.width), th: Math.max(r.height, ay1 - ay0, hit.height), bar, over: bar || !!mine && mine.getBoundingClientRect().bottom > band + 0.5, cover: own ? "" : !at ? "nothing" : (seen(at) ? "" : "invisible ") + desc(at) }]; });
    for (const s of sel) boxes[s] = [...d.querySelectorAll(s)].map((e) => { const r = e.getBoundingClientRect(), c = w.getComputedStyle(e);
      return { x: r.x, y: r.y, w: r.width, h: r.height, sw: e.scrollWidth, cw: e.clientWidth, cols: c.gridTemplateColumns, gap: c.columnGap, display: c.display }; });
    // a scroller scrolling sideways, a code block's own aside
    const wide = [...d.querySelectorAll("body *")].filter((e) => e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(w.getComputedStyle(e).overflowX) && !e.closest("pre, .output, textarea"))
      .map((e) => e.tagName.toLowerCase() + (e.className && typeof e.className === "string" ? "." + e.className.trim().split(/\\s+/).join(".") : ""));
    // every scroller at its start, then at its end
    const scrollers = [...d.querySelectorAll("body *")].filter((e) => scrolls(e) && (e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1));
    const at = (end) => (scrollers.forEach((e) => e.scrollTo(end ? e.scrollWidth : 0, end ? e.scrollHeight : 0)), measure());
    const controls = [...at(false), ...at(true)];
    const boxed = [...d.querySelectorAll(layers + ", .pop")].filter(shown).map((e) => { const r = e.getBoundingClientRect();
      return { name: desc(e), top: r.top, bottom: r.bottom, under: e.matches(".app, .settings-screen, .pop") }; });
    out[f.dataset.k] = { iw: w.innerWidth, ih: w.innerHeight, sw: d.documentElement.scrollWidth, wide, boxes, controls, band, banded: !!bar || vvh < w.innerHeight, edge: vvh, kb, layers: boxed }; }
  document.getElementById("out").textContent = JSON.stringify(out); });</script></body></html>`
  const dir = mkdtempSync(join(tmpdir(), 'dd-layout-'))
  try {
    writeFileSync(join(dir, 'page.html'), page)
    const p = Bun.spawn(
      [
        CHROME,
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${join(dir, 'profile')}`,
        '--window-size=900,900',
        '--virtual-time-budget=5000',
        '--dump-dom',
        `file://${join(dir, 'page.html')}`,
      ],
      { stdout: 'pipe', stderr: 'ignore' },
    )
    const m = /<pre id="out">(.*?)<\/pre>/s.exec(await new Response(p.stdout).text())
    if (!m?.[1]) throw new Error('Chrome reported no layout')
    return JSON.parse(m[1].replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
// What a frame breaks of the one layout rule (DD-70): the page or a scroller scrolls sideways, two of .wi-grid's children
// overlap, or one leaves its grid track. Needs ".wi-grid" and ".wi-grid > *" among the selectors.
export function misfits(k: string, f: Frame): string[] {
  const out = [
    ...(f.sw > f.iw ? [`${k}: the page scrolls sideways (${f.sw} > ${f.iw})`] : []),
    ...f.wide.map((x) => `${k}: ${x} scrolls sideways`),
  ]
  const shown = (s: string) => f.boxes[s]!.filter((x) => x.display !== 'none' && x.w > 0)
  for (const g of shown('.wi-grid')) {
    const kids = shown('.wi-grid > *') // one .wi-grid a frame
    const gap = parseFloat(g.gap) || 0,
      tracks: [number, number][] = []
    for (const c of g.cols.split(' ').map(parseFloat))
      tracks.push([tracks.length ? tracks.at(-1)![1] + gap : g.x, (tracks.length ? tracks.at(-1)![1] + gap : g.x) + c])
    kids.forEach((a, i) => {
      if (!tracks.some(([l, r]) => a.x >= l - 1 && a.x + a.w <= r + 1))
        out.push(`${k}: .wi-grid child ${i} (${a.x}+${a.w}) leaves its track (${JSON.stringify(tracks)})`)
      kids.slice(i + 1).forEach((b, j) => {
        if (a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1)
          out.push(`${k}: .wi-grid children ${i} and ${i + j + 1} overlap`)
      })
    })
  }
  return out
}
// What a frame hides of its controls: what shows of one, at its scrollers' start or end, outside the safe frame (under the
// notch, a side inset, the home bar, the band), one whose centre another element covers (an invisible layer too), and,
// docked (the screen keeps a control at its bottom), a gap over the band past 24 px, and the home bar where the frame's
// edge is the band: the inset counted twice.
const TOUCH = 44 // style.css --touch: a finger's target
export function unreachable(k: string, f: Frame, safe: Safe, docked = false): string[] {
  const out: string[] = [],
    r = Math.round
  for (const c of f.controls) {
    const bottom = c.over || f.band >= f.edge ? f.edge - (f.kb ? 0 : safe.b) : f.band, // a bar pads the home bar itself
      at = `${k}: ${c.name}`
    if (c.clip) {
      out.push(`${at} clipped out by ${c.clip}`)
      continue
    }
    if (c.y < safe.t - 0.5) out.push(`${at} under the notch (top ${r(c.y)} < ${safe.t})`)
    if (c.y + c.h > bottom + 0.5) out.push(`${at} under the bottom band (bottom ${r(c.y + c.h)} > ${r(bottom)})`)
    if (c.x < safe.l - 0.5) out.push(`${at} under the left inset (left ${r(c.x)} < ${safe.l})`)
    if (c.x + c.w > f.iw - safe.r + 0.5)
      out.push(`${at} under the right inset (right ${r(c.x + c.w)} > ${f.iw - safe.r})`)
    if (c.cover) out.push(`${at} covered by ${c.cover}`)
    if (c.tw < TOUCH - 0.5 || c.th < TOUCH - 0.5)
      out.push(`${at} smaller than ${TOUCH}×${TOUCH} (${r(c.tw)}×${r(c.th)})`)
  }
  for (const l of f.layers) {
    const limit = l.under ? f.band : f.edge
    if (l.bottom > limit + 0.5)
      out.push(`${k}: ${l.name} runs past ${l.under ? 'the band' : "the screen's edge"} (${r(l.bottom)} > ${r(limit)})`)
  }
  const main = f.controls.filter((c) => !c.bar && !c.clip),
    most = 24 + (f.banded ? 0 : safe.b) // the screen's own gap (the composer's 17 px), and the home bar the band leaves
  const gap = f.band - Math.max(...main.map((c) => c.y + c.h))
  if (docked && main.length && gap > most) out.push(`${k}: ${r(gap)} px under its last control (> ${most})`)
  return [...new Set(out)]
}

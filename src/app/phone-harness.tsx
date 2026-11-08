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
import { state } from '../client/store.ts'
import { asProjectId } from '../ids.ts'
import { all } from './factory-harness.tsx'
import { Work } from './work.tsx'

;(globalThis as any).document ??= { addEventListener() {}, removeEventListener() {} }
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
  }
}

// tickets: the client's ticket calls in place of the mock's (a test's spies); long: the long fixtures.
export async function board(item?: string, tickets: object = {}, long = false) {
  const m = mockClient(long)
  state.prs.set('local/p1', await m.call('local', 'pr.list', { project: asProjectId('p1') }))
  const listed = await m.tickets.list()
  for (const h of state.hosts) for (const p of h.projects) if (p.origin) state.tickets.set(p.origin, listed)
  const client = { tickets: { ...m.tickets, config: async () => ({ repos: {} }), ...tickets }, call: m.call } as never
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
export type Frame = { iw: number; sw: number; wide: string[]; boxes: Record<string, Box[]> }
export async function layout(
  selectors: string[],
  screens: Record<string, string>,
  o = { w: 390, h: 844, phone: true },
): Promise<Record<string, Frame>> {
  if (!CHROME) throw new Error('the layout tests need Chrome or Chromium: set CHROME to its binary')
  // a phone frame's key ending in Kb: the keyboard up, 380 px of the 844 left (phone.tsx phoneDoc's html.kb and --vvh)
  const frame = (body: string, kb = false) =>
    `<!doctype html><html class="${o.phone ? 'phone' : ''}${kb ? ' kb" style="--vvh: 380px' : ''}" data-theme="dark"><head><meta charset="utf-8"><link rel="stylesheet" href="${CSS}"></head><body><div id="root">${body}</div></body></html>`
  const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const page = `<!doctype html><html><body>${Object.entries(screens)
    .map(
      ([k, b]) =>
        `<iframe data-k="${k}" width="${o.w}" height="${o.h}" srcdoc="${esc(frame(b, o.phone && k.endsWith('Kb')))}"></iframe>`,
    )
    .join('')}<pre id="out"></pre>
<script>addEventListener("load", () => { const out = {}; const sel = ${JSON.stringify(selectors)};
  for (const f of document.querySelectorAll("iframe")) { const d = f.contentDocument, w = d.defaultView, boxes = {};
    for (const s of sel) boxes[s] = [...d.querySelectorAll(s)].map((e) => { const r = e.getBoundingClientRect(), c = w.getComputedStyle(e);
      return { x: r.x, y: r.y, w: r.width, h: r.height, sw: e.scrollWidth, cw: e.clientWidth, cols: c.gridTemplateColumns, gap: c.columnGap, display: c.display }; });
    // a scroller scrolling sideways, a code block's own aside
    const wide = [...d.querySelectorAll("body *")].filter((e) => e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(w.getComputedStyle(e).overflowX) && !e.closest("pre, .md-code, textarea"))
      .map((e) => e.tagName.toLowerCase() + (e.className && typeof e.className === "string" ? "." + e.className.trim().split(/s+/).join(".") : ""));
    out[f.dataset.k] = { iw: w.innerWidth, sw: d.documentElement.scrollWidth, wide, boxes }; }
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

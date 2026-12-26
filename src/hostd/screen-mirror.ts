// A page's content for the viewers that draw it by themselves (protocol ScreenDom): what the page's recorder says
// (screen-mirror-page.ts), the files it names and the host's fonts, in a queue for each viewer. No event may get lost:
// a viewer too far behind gets the whole content again.
import { randomUUID } from 'node:crypto'

import { SCREEN_FRAME, type ScreenFrameKind, type ScreenRes, type ScreenRest, screenTile } from '../protocol.ts'
import { type Face, fontFile, type HostFonts } from './screen-fonts.ts'
import { mirrorCode, type Said } from './screen-mirror-page.ts'

const QUEUE_MAX = 32 << 20, // characters
  LATE_MS = 1500, // a new page with no content by then shows as pictures meanwhile
  FILE_MAX = 10 << 20,
  FILES_MAX = 2000, // that a page may name at once
  URL_MAX = 8192
const utf8 = new TextEncoder()
const bare = (url: string) => url.split('#')[0]! // as a request has it

export interface MirrorView {
  live: boolean // it has the content
  islands: boolean // its content has places that only a picture shows
}
type Loaded = { data: Uint8Array; font?: string } // font: this is the family's last face
type Reader = MirrorView & {
  doc: string | undefined // to be told, with base
  events: string[]
  focus: number | undefined
  base: boolean // to be told
  none: boolean // to be told: its content is no longer the page's, pictures come
  rest: string | undefined
  scrolled: Map<number, string> // by element: the last word on each
  size: number // of events
  files: (() => Promise<Loaded | undefined>)[]
  loading: boolean
  loaded: Loaded | undefined
  fonts: Set<string> // that it got, whole
  asked: Set<string> // fonts on their way
}

export function createMirror(o: {
  call: <R = unknown>(method: string, params?: object) => Promise<R>
  frame: string // the page's main frame
  fonts: () => Promise<HostFonts>
  pump: () => void // a reader has something, or its wish for pictures changed
  stirred: () => void // the page changed
}) {
  const out = `dd${randomUUID().replaceAll('-', '')}`, // the page cannot guess them
    own = `${out}m`
  const readers = new Set<Reader>()
  let script: Promise<string> | undefined, // while anyone reads
    fonts: HostFonts | undefined,
    files = new Map<string, { token: string; css?: true }>(), // the document's addresses that no answer had yet
    asks = new Map<string, string>(), // requests under way -> their address
    late: Timer | undefined

  // A page's file as the browser has it: only what the page itself loaded.
  const content = async (url: string): Promise<Uint8Array> => {
    const bytes = (text: string, base64: boolean) =>
      base64 ? new Uint8Array(Buffer.from(text, 'base64')) : utf8.encode(text)
    try {
      const r = await o.call<{ content: string; base64Encoded: boolean }>('Page.getResourceContent', {
        frameId: o.frame,
        url,
      })
      return bytes(r.content, r.base64Encoded)
    } catch (e) {
      // Chrome lists a font that the page loaded, and gives no bytes of it: its cache does
      const { frameTree } = await o.call<{ frameTree: { resources: { url: string }[] } }>('Page.getResourceTree')
      if (!frameTree.resources.some((r) => r.url === url)) throw e
    }
    const { resource } = await o.call<{ resource: { stream?: string } }>('Network.loadNetworkResource', {
      frameId: o.frame,
      url,
      options: { disableCache: false, includeCredentials: true },
    })
    const handle = resource.stream,
      parts: Uint8Array[] = []
    if (!handle) throw new Error('no such file')
    for (let size = 0, eof = false; !eof && size <= FILE_MAX;) {
      const r = await o.call<{ data: string; eof: boolean; base64Encoded?: boolean }>('IO.read', { handle })
      parts.push(bytes(r.data, !!r.base64Encoded))
      size += parts.at(-1)!.length
      eof = r.eof
    }
    void o.call('IO.close', { handle }).catch(() => {})
    return new Uint8Array(Buffer.concat(parts))
  }
  const load = async (token: string, url: string, css?: boolean): Promise<Loaded | undefined> => {
    const had = files.has(url)
    // always anew: a load of the document before may have left its own token
    if (had || files.size < FILES_MAX) files.set(url, { token, ...(css && { css: true as const }) })
    if ([...asks.values()].includes(bare(url))) return // Chrome would give the part that is there: net() tries again
    let b: Uint8Array | undefined = await content(url).catch(() => undefined)
    if (!b?.length) return // likewise
    if (!had) files.delete(url)
    if (b.length > FILE_MAX) return
    if (css) {
      const text = JSON.stringify(new TextDecoder().decode(b))
      const r = await run<string>(`css(${text}, ${JSON.stringify(url)})`)
      if (typeof r !== 'string') return
      b = utf8.encode(r)
    }
    const name: ScreenRes = {
      token,
      ...(css && { css }),
      ...(new TextDecoder().decode(b.subarray(0, 200)).trimStart().startsWith('<') && { type: 'image/svg+xml' }),
    }
    return { data: screenTile(JSON.stringify(name), b) }
  }
  const face = async (family: string, f: Face, left: number): Promise<Loaded | undefined> => {
    const b = await fontFile(f),
      name: ScreenRes = { font: `dd ${family}`, weight: f.weight, style: f.style, left }
    return (
      b && { data: screenTile(JSON.stringify(name), Bun.deflateSync(b, { level: 1 })), ...(!left && { font: family }) }
    )
  }
  const run = async <R>(what: string) =>
    (
      await o.call<{ result: { value?: R } }>('Runtime.evaluate', {
        expression: `window[${JSON.stringify(own)}]?.${what}`,
        returnByValue: true,
      })
    ).result.value

  let stopped: Promise<unknown> = Promise.resolve() // else a stop under way would end the next one's recorder
  const start = async () => {
    await stopped
    fonts ??= await o.fonts()
    const source = mirrorCode(out, own, fonts.names)
    // a viewer has no scrollbars, or other ones: they would take the page's width
    await o.call('Emulation.setScrollbarsHidden', { hidden: true })
    await o.call('Runtime.addBinding', { name: out })
    const { identifier } = await o.call<{ identifier: string }>('Page.addScriptToEvaluateOnNewDocument', { source })
    await o.call('Runtime.evaluate', { expression: source })
    return identifier
  }
  const stop = () => {
    const was = script
    script = undefined
    files.clear()
    clearTimeout(late)
    stopped = Promise.resolve(was)
      .then((identifier) =>
        Promise.all([
          o.call('Page.removeScriptToEvaluateOnNewDocument', { identifier }),
          o.call('Emulation.setScrollbarsHidden', { hidden: false }),
          run('stop()'),
        ]),
      )
      .catch(() => {}) // the page is gone
  }
  // A new reader's first content. The recorder says one as it starts; asked twice, the second one is the same content.
  const snap = () => {
    if (script) void script.then(() => run('snap()')).catch(() => {})
    else {
      const mine = (script = start())
      mine.catch(() => script === mine && (script = undefined)) // it stays with the pictures
    }
  }
  const drop = (r: Reader) =>
    Object.assign(r, {
      none: r.live || r.none,
      live: false,
      islands: false,
      events: [],
      rest: undefined,
      scrolled: new Map(),
      size: 0,
      files: [],
      loaded: undefined,
      asked: new Set<string>(),
    })

  return {
    // A binding's word. true: it was the recorder's. The page can call it too, so nothing in it is trusted.
    hear(name: string, payload: string) {
      if (name !== out) return false
      const cut = payload.indexOf('\n')
      let said: Said
      try {
        said = JSON.parse(payload.slice(0, cut)) as Said
      } catch {
        return true
      }
      if (!said || typeof said !== 'object') return true
      const event = payload.slice(cut + 1)
      if (said.fresh && event.startsWith('{"type":4')) files.clear()
      const named = (Array.isArray(said.files) ? said.files.slice(0, FILES_MAX) : []).filter(
          (f) =>
            Array.isArray(f)
            && typeof f[0] === 'string'
            && f[0].length < 40
            && typeof f[1] === 'string'
            && f[1].length <= URL_MAX,
        ),
        known = new Set(Object.values(fonts?.names ?? {})),
        used = (Array.isArray(said.fonts) ? said.fonts : []).filter((f) => known.has(f))
      const whole = !!said.snap && event.startsWith('{"type":2')
      if (whole) clearTimeout(late)
      for (const r of readers) {
        if (said.snap && r.live && !said.fresh) continue // another reader's
        if (!said.snap && !r.live) continue
        if (typeof said.focus === 'number') {
          r.focus = said.focus
          continue
        }
        if (said.rest) {
          r.rest = JSON.stringify(said.rest)
          const { islands } = said.rest as Partial<ScreenRest>
          r.islands = Array.isArray(islands) && islands.length > 0
          continue
        }
        if (said.fresh) ((r.islands = false), (r.rest = undefined))
        r.events.push(event)
        r.size += payload.length
        r.rest = undefined // of what was before
        r.files.push(
          ...named.map(
            ([token, url, css]) =>
              () =>
                load(token, url, css),
          ),
        )
        for (const f of used)
          if (!r.fonts.has(f) && !r.asked.has(f)) {
            const { asked } = r
            asked.add(f)
            void fonts?.faces(f).then((all) => {
              if (r.asked !== asked) return // dropped meanwhile: the next content names it again
              r.files.unshift(...all.map((x, i) => () => face(f, x, all.length - 1 - i))) // the lines break by them: first
              o.pump()
            })
          }
        if (whole) {
          r.live = r.base = true
          if (typeof said.doc === 'string' && /^\w{1,12}$/.test(said.doc)) r.doc = said.doc
        }
        if (r.size > QUEUE_MAX || r.files.length > 2 * FILES_MAX) {
          drop(r)
          if (event.length < QUEUE_MAX) snap() // else the page is too large: pictures
        }
      }
      o.stirred()
      o.pump()
      return true
    },
    // The browser's other words: a file of the page is there now; another page took its place.
    net(method: string, params: unknown) {
      const p = params as { requestId: string; request: { url: string }; frame: { id: string; loaderId: string } }
      if (method === 'Network.requestWillBeSent') {
        const { url } = p.request
        // a redirect asks again: the page names the first
        if (!asks.has(p.requestId) && asks.size < FILES_MAX && url.length <= URL_MAX) asks.set(p.requestId, bare(url))
      } else if (method === 'Network.loadingFailed') asks.delete(p.requestId)
      else if (method === 'Page.frameNavigated' && p.frame.id === o.frame) {
        // Chrome tells no end of what the page before still loaded
        for (const id of asks.keys()) if (id !== p.frame.loaderId) asks.delete(id)
        if (!readers.size) return
        void o.call('Emulation.setScrollbarsHidden', { hidden: true }).catch(() => {}) // another process has it, that knows nothing
        clearTimeout(late)
        late = setTimeout(() => {
          readers.forEach(drop)
          o.pump()
        }, LATE_MS)
      } else if (method === 'Network.loadingFinished') {
        const url = asks.get(p.requestId)
        asks.delete(p.requestId)
        const came = [...files].filter(([x]) => bare(x) === url)
        if (!came.length) return
        for (const [x, f] of came) {
          files.delete(x)
          for (const r of readers) if (r.live) r.files.push(() => load(f.token, x, f.css))
        }
        o.pump()
      }
    },
    // fonts: the families that it has; this one's are added.
    read(fonts: Set<string>): Reader {
      const r: Reader = {
        live: false,
        islands: false,
        events: [],
        focus: undefined,
        base: false,
        none: false,
        rest: undefined,
        scrolled: new Map(),
        size: 0,
        files: [],
        loading: false,
        loaded: undefined,
        fonts,
        asked: new Set(),
        doc: undefined,
      }
      readers.add(r)
      snap()
      return r
    },
    leave(r: MirrorView) {
      readers.delete(r as Reader)
      if (!readers.size) stop()
    },
    // A reader's next frame, if there is one: what changed.
    changes(view: MirrorView): [ScreenFrameKind, Uint8Array] | undefined {
      const r = view as Reader
      if (r.none) {
        r.none = false
        return [SCREEN_FRAME.dom, Bun.deflateSync(utf8.encode('null'))]
      }
      const { serif: text, arial: control, monospace: mono } = fonts?.names ?? {},
        doc = r.doc === undefined ? '' : `,"doc":${JSON.stringify(r.doc)}`,
        base = r.base && text && control && mono ? `,"base":${JSON.stringify({ text, control, mono })}` : ''
      r.base = false
      if (r.events.length || r.rest || r.scrolled.size || r.focus !== undefined) {
        const said = `{"events":[${r.events.join(',')}]${r.rest ? `,"rest":${r.rest}` : ''}${r.scrolled.size ? `,"scrolled":[${[...r.scrolled.values()].join(',')}]` : ''}${r.focus === undefined ? '' : `,"focus":${r.focus}`}${base}${doc}}`
        r.doc = undefined
        r.events = []
        r.rest = r.focus = undefined
        r.scrolled.clear()
        r.size = 0
        return [SCREEN_FRAME.dom, Bun.deflateSync(utf8.encode(said), { level: 1 })]
      }
    },
    // Then what the content names, one at a time.
    file(view: MirrorView): [ScreenFrameKind, Uint8Array] | undefined {
      const r = view as Reader,
        b = r.loaded
      r.loaded = undefined
      if (!r.loading && r.files.length) {
        r.loading = true
        void r.files.shift()!()
          .catch(() => undefined)
          .then((x) => {
            r.loading = false
            r.loaded = x
            o.pump()
          })
      }
      if (b?.font) r.fonts.add(b.font)
      return b && [SCREEN_FRAME.res, b.data]
    },
    // A scroll that the viewer did already: the same place here, then the word on where that is. wheel: gives the page
    // the event first; one that takes it for itself (a map) does not scroll.
    async scroll(
      view: MirrorView,
      e: { doc: string; id: number; n: number; x?: number; y: number },
      wheel?: () => Promise<unknown>,
    ) {
      if (wheel) {
        if (!(await run(`hold(${JSON.stringify(e.doc)})`))) return // another page: it was not meant for that
        await wheel().catch(() => undefined) // scroll() below ends the hold in any case
      }
      const at = await run<[x: number, y: number, kept: boolean] | null>(
        `scroll(${JSON.stringify(e.doc)}, ${e.id}, ${e.x ?? null}, ${e.y})`,
      )
      const r = view as Reader
      if (!at || !r.live || !readers.has(r)) return
      const [x, y, kept] = at
      r.scrolled.set(e.id, JSON.stringify({ n: e.n, id: e.id, x, y, ...(kept && { kept }) }))
      r.rest = undefined // of before
      o.pump()
    },
    // Where a place in an element is now. null: the element is gone, or its document.
    find: async (e: { doc: string; id: number; x: number; y: number }, at: { x: number; y: number }) =>
      (await run<{ x: number; y: number } | null>(
        `find(${JSON.stringify(e.doc)}, ${e.id}, ${e.x}, ${e.y}, ${at.x}, ${at.y})`,
      )) ?? null,
  }
}

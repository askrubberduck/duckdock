// A workspace's screen as a page in this host's own Chrome (PagePort). A Chrome for each project, with a profile of
// its own and never the human's; a tab for each workspace. It has no window and opens no port (screens/cdp.ts).
// A tab's picture: Chrome's screencast (a JPEG at one pixel a CSS pixel) goes to a helper page in the same Chrome,
// whose VideoEncoder makes it H.264, an encoder for each viewer. Once the picture rests, a sharp JPEG follows.
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'

import { installedBrowsers } from '../../client/hosts/browser.ts'
import { killGroup, quiet, within } from '../../node/proc.ts'
import {
  type BrowserId,
  HostError,
  type ProjectId,
  SCREEN_FRAME,
  SCREEN_SCALE,
  type ScreenFrameKind,
  type ScreenInput,
  type ScreenLogs,
  type ScreenPin,
  type ScreenSpot,
  type ScreenState,
  screenTile,
  SCREEN_TILE,
} from '../../protocol.ts'
import { toolPath } from '../tool-path.ts'
import { createHands, hushed } from './agent.ts'
import { AHEAD_IN_PAGE, type Ahead, createAhead } from './ahead.ts'
import { type Cdp, createCdp } from './cdp.ts'
import { type HostFonts, hostFonts } from './fonts.ts'
import { createMirror, type MirrorView } from './mirror.ts'
import { createPins, PINS_IN_PAGE } from './pins.ts'
import type { Screen, PagePort, ScreenAct, ScreenSize } from './screens.ts'

const RETELL_MS = 100,
  BLANK_MS = 5000,
  START_MS = 30_000, // a cold Chrome on a loaded host
  CLOSE_MS = 3000,
  REST_MS = 150, // a picture unchanged for so long rests
  IDLE_MS = 600, // and no input came for so long: a still between two typed keys would hold up the next picture
  GAP_MAX_MS = 5000,
  LANDED_MS = 1000, // a scroll that no frame shows
  ROLL_MAX_MS = 5000, // of a viewer that went without a word
  AGENT_MS = 20_000, // for what an agent reads or does: a page that hangs answers nothing
  SHOWS_MS = 150, // an act's effect starts by then
  LOAD_MS = 15_000,
  PINS_MS = 100, // between two looks at where the pins stand
  LOGS_MS = 300, // between two logs frames
  PINS_LATE_MS = 300, // before the next look when some were not looked for yet
  SHOT_MS = 4000 // a screenshot can fail or never answer, as the page navigates or changes its size

const FLAGS = [
  '--headless=new',
  '--remote-debugging-pipe',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--mute-audio',
  // As the tabs' own (deviceScaleFactor): else Chrome changes a page's scale for each screenshot, and a click meanwhile
  // lands elsewhere.
  `--force-device-scale-factor=${SCREEN_SCALE}`,
  // no question of the OS's keychain: the profile dir is this user's alone
  '--password-store=basic',
  '--use-mock-keychain',
  // each tab draws while another one is in front
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
]

// The helper page. hostd answers its request itself (Fetch.fulfillRequest): https makes it a secure context, which
// VideoEncoder wants, and nothing listens. feed gives 'K' or 'D' and the frame in base64, '' when the encoder's rate
// control dropped it.
const HELPER_URL = 'https://screen.duckdock.invalid/'
const HELPER = `<!doctype html><script>
const all = new Map()
const config = (codec, width, height) => ({ codec, width, height, bitrate: Math.max(1e6, width * height * 5), framerate: 30, latencyMode: 'realtime', avc: { format: 'annexb' } })
const can = async (codec) => 'VideoEncoder' in window && (await VideoEncoder.isConfigSupported(config(codec, 640, 480))).supported === true
const drop = (id) => { const x = all.get(id); all.delete(id); if (x && x.enc.state !== 'closed') x.enc.close() }
const pages = new Map() // a tab's content (screens/ahead.ts Content)
const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
const uncut = (id) => { for (const p of pages.get(id)?.parts ?? []) p.img.close(); pages.delete(id) }
async function cut(id, content, ...tiles) {
  if (content) {
    const c = JSON.parse(content)
    for (const p of c.parts) p.img = await createImageBitmap(new Blob([bytes(p.png)], { type: 'image/png' }))
    uncut(id)
    pages.set(id, c)
  }
  const { width, height, back, parts } = pages.get(id)
  return Promise.all(tiles.map(async (n) => {
    const top = n * ${SCREEN_TILE}, c = new OffscreenCanvas(width, Math.min(${SCREEN_TILE}, height - top)), x = c.getContext('2d')
    for (const colour of ['white', back]) { x.fillStyle = colour; x.fillRect(0, 0, c.width, c.height) }
    x.translate(0, -top)
    for (const { img, x: left, y, clip } of parts) {
      x.save()
      if (clip) { x.beginPath(); x.rect(clip.x, clip.y, clip.width, clip.height); x.clip() }
      x.drawImage(img, left, y)
      x.restore()
    }
    return text(new Uint8Array(await (await c.convertToBlob({ type: 'image/webp', quality: 0.6 })).arrayBuffer()))
  }))
}
const text = (b) => {
  let s = ''
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192))
  return btoa(s)
}
const again = (id) => { const x = all.get(id); if (x) x.key = true }
async function feed(id, codec, jpeg) {
  const img = await createImageBitmap(new Blob([bytes(jpeg)], { type: 'image/jpeg' }))
  const w = img.width & ~1, h = img.height & ~1
  let x = all.get(id)
  if (!x || x.w !== w || x.h !== h || x.enc.state === 'closed') {
    drop(id)
    const y = x = { w, h, key: true, got: null }
    x.enc = new VideoEncoder({ output: (c) => { y.got = c }, error: () => {} })
    x.enc.configure(config(codec, w, h))
    all.set(id, x)
  }
  const f = new VideoFrame(img, { timestamp: Math.round(performance.now() * 1000) })
  img.close()
  const key = x.key
  x.key = false // now: one asked for meanwhile is the next frame's
  x.enc.encode(f, { keyFrame: key })
  f.close()
  await x.enc.flush()
  const c = x.got
  x.got = null
  if (!c) return (x.key ||= key), ''
  const b = new Uint8Array(c.byteLength)
  c.copyTo(b)
  return (c.type === 'key' ? 'K' : 'D') + text(b)
}
</script>`

// Constrained Baseline, at the lowest level that takes the size: 3.1, 4.0, else 5.1.
const avc = ({ width, height }: ScreenSize) => {
  const blocks = Math.ceil(width / 16) * Math.ceil(height / 16)
  return `avc1.42E0${blocks <= 3600 ? '1F' : blocks <= 8192 ? '28' : '33'}`
}

// What is selected, in the field or the frame that has the focus; a password never.
const COPY_MAX = 1 << 20
const COPY = `(() => {
  let d = document, e
  for (;;) {
    e = d.activeElement
    while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement
    const inner = e?.nodeName === 'IFRAME' && e.contentDocument
    if (!inner) break
    d = inner
  }
  if (e?.matches('input[type=password]')) return ''
  let s = ''
  if (e?.matches('input, textarea')) try { s = e.value.slice(e.selectionStart, e.selectionEnd) } catch {}
  return (s || d.getSelection().toString()).slice(0, ${COPY_MAX})
})()`
// In each page, in a world of its own that the page cannot reach. It also tells the field that has the focus (FIELD).
const FIELD = 'duckdockField'
const IN_PAGE = `{
  const s = new CSSStyleSheet()
  s.replaceSync(':root { caret-animation: manual }')
  document.adoptedStyleSheets.push(s)
  const tell = () => {
    let e = document.activeElement
    while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement
    const typed = e?.isContentEditable || e?.matches('textarea, input:not([type=button], [type=submit], [type=reset], [type=checkbox], [type=radio], [type=range], [type=color], [type=file], [type=image])')
    ${FIELD}(!typed ? '' : e.type === 'password' ? 'secret' : 'text')
  }
  addEventListener('focusin', tell, true)
  addEventListener('focusout', () => setTimeout(tell), true)
  if (top === self) ${FIELD}('')
}
${AHEAD_IN_PAGE}
${PINS_IN_PAGE}`

type History = { currentIndex: number; entries: { id: number; url: string; title: string }[] }
type Frame = { data: string; sessionId: number; metadata: { pageScaleFactor: number; timestamp: number } } // sessionId: the frame's own number, for its ack
type TargetInfo = { targetInfo: { targetId: string; type: string; openerId?: string } }
type Wheel = Extract<ScreenInput, { do: 'wheel' }>
type Viewer = {
  id: number // its encoder's, in the helper page that all tabs of a Chrome share
  h264: boolean
  room: () => boolean
  out: (kind: ScreenFrameKind, data: Uint8Array) => void
  untold: boolean // the state did not go to it yet
  late: boolean // the shown picture did not go to it yet
  busy: boolean // its encoder works
  sharp: boolean // it has the still
  wants: boolean // pictures, when last asked
  fonts: Set<string> // the host's, that it has
  dom?: MirrorView // it draws the page's content by itself
  ahead: boolean // it scrolls by itself
  told?: Ahead // the last one it was told of
  has: Set<string> // told's tiles that it has
  last?: number // the n of its last scroll
  copied?: Uint8Array // the last one it asked for: it waits for room
  rollsAt: number // when it said so last
  rolls: boolean // it scrolls now: no picture till its end
  rolled?: { n: number; at: number } // the end's: a frame after at shows it
  here?: number // that n, to be told
  pins: { id: string; pin: ScreenPin }[] // it follows
  line?: number // the next line of the log for it; undefined: it shows none
  errors: number // that it was told of
  unsaid: boolean // the log has news for it, and had no room
  pinned: string // where they stood, as told
}
interface Browser {
  cdp: Cdp
  helper: <R>(call: string, ...args: (string | number)[]) => Promise<R>
  fonts: () => Promise<HostFonts>
  h264: boolean
  tabs: Map<string, Tab>
  held: number // tabs, those that open too
  closing: boolean
  gone: Promise<void>
  close(): void
}
interface Tab extends Screen {
  changed(): void // its address or title
  lost(): void // its page is gone
  ready: Promise<unknown>
}

export function createWebScreens(o: {
  dir: string
  projects(): ProjectId[]
  browser(): BrowserId | undefined
}): PagePort {
  const browsers = new Map<ProjectId, Promise<Browser>>(),
    clearing = new Map<ProjectId, Promise<void>>(),
    profile = (id: ProjectId) => join(o.dir, id)
  let stopped = false

  async function launch(project: ProjectId): Promise<Browser> {
    const want = o.browser(),
      exe = installedBrowsers().find((b) => b.id === want)?.exe ?? toolPath('chrome')
    if (!exe) throw new HostError('browser', 'no Chrome on this host')
    mkdirSync(profile(project), { recursive: true, mode: 0o700 })
    const p = spawn(exe, [...FLAGS, `--user-data-dir=${profile(project)}`, 'about:blank'], {
      stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
      detached: true, // a group of its own, killed whole
      cwd: profile(project),
    })
    let said = ''
    p.stderr!.on('data', (b: Buffer) => (said = (said + b.toString()).slice(-8000)))
    const tabs: Browser['tabs'] = new Map(),
      from = p.stdio[4] as Readable,
      cdp = createCdp(p.stdio[3] as Writable, from)
    const gone = new Promise<void>((r) => {
      p.on('error', () => r()) // no such program
      p.on('exit', () => r())
      from.on('close', () => r()) // Bun can lose an exit (node/proc.ts)
    }).then(() => {
      cdp.end()
      if (p.pid) killGroup(p.pid, 'SIGKILL')
      browsers.delete(project)
      for (const t of tabs.values()) t.lost()
    })
    const b: Omit<Browser, 'helper' | 'fonts' | 'h264'> = {
      cdp,
      tabs,
      held: 0,
      closing: false,
      gone,
      close() {
        b.closing = true
        void quiet(cdp.call('Browser.close')) // it writes its cookies first
        const late = setTimeout(() => p.pid && killGroup(p.pid, 'SIGKILL'), CLOSE_MS)
        void gone.then(() => clearTimeout(late))
      },
    }
    try {
      const helper = await within(Promise.race([begin(cdp, tabs), gone.then(() => null)]), START_MS, () => {
        throw new Error(`no answer to ${cdp.waiting().join(', ') || 'its first page'}`)
      })
      if (!helper) throw new Error('it ended')
      return Object.assign(b, helper)
    } catch (e) {
      console.error(`duckdock hostd: ${exe} did not start: ${(e as Error).message}\n${said.slice(-1000)}`)
      b.close()
      if (p.pid) killGroup(p.pid, 'SIGKILL')
      await gone // else its end would drop the next one's entry
      if (/No usable sandbox/i.test(said))
        throw new HostError('sandbox', `${exe} does not start: its sandbox cannot start here`)
      throw new Error(`${exe} does not start: it gave no answer`)
    }
  }

  // The browser's own events, and its helper page.
  async function begin(cdp: Cdp, tabs: Browser['tabs']) {
    cdp.hear('', (method, params) => {
      if (method === 'Target.targetCreated') {
        const { targetInfo: t } = params as TargetInfo
        // a window that a page opened shows to nobody: its tab goes to the address instead (Page.windowOpen)
        if (t.type === 'page' && t.openerId && tabs.has(t.openerId))
          void quiet(cdp.call('Target.closeTarget', { targetId: t.targetId }))
      } else if (method === 'Target.targetInfoChanged') tabs.get((params as TargetInfo).targetInfo.targetId)?.changed()
      else if (method === 'Target.targetCrashed') tabs.get((params as { targetId: string }).targetId)?.close()
      else if (method === 'Target.targetDestroyed') tabs.get((params as { targetId: string }).targetId)?.lost()
    })
    await cdp.call('Target.setDiscoverTargets', { discover: true })
    await cdp.call('Browser.setDownloadBehavior', { behavior: 'deny' })
    const { session } = await page(cdp),
      loaded = Promise.withResolvers<void>()
    cdp.hear(session, (method, params) => {
      if (method === 'Page.loadEventFired') loaded.resolve()
      if (method !== 'Fetch.requestPaused') return
      const { requestId, request } = params as { requestId: string; request: { url: string } }
      const ours = request.url === HELPER_URL
      void quiet(
        cdp.call(
          'Fetch.fulfillRequest',
          {
            requestId,
            responseCode: ours ? 200 : 404,
            responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }],
            body: ours ? btoa(HELPER) : '',
          },
          session,
        ),
      )
    })
    await cdp.call('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, session)
    await cdp.call('Page.enable', {}, session)
    await cdp.call('Page.navigate', { url: HELPER_URL }, session)
    await loaded.promise
    const { result } = await cdp.call<{ result: { objectId: string } }>(
      'Runtime.evaluate',
      { expression: 'globalThis' },
      session,
    )
    const helper = async <R>(name: string, ...args: (string | number)[]) => {
      const r = await cdp.call<{ result: { value: R }; exceptionDetails?: { text: string } }>(
        'Runtime.callFunctionOn',
        {
          functionDeclaration: `(...a) => ${name}(...a)`,
          objectId: result.objectId,
          arguments: args.map((value) => ({ value })),
          awaitPromise: true,
          returnByValue: true,
        },
        session,
      )
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
      return r.result.value
    }
    const fonts = () => hostFonts((method, params = {}) => cdp.call(method, params, session))
    return { helper, fonts, h264: await helper<boolean>('can', 'avc1.42E01F') }
  }

  async function page(cdp: Cdp) {
    const { targetId } = await cdp.call<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
      newWindow: true,
    })
    const { sessionId } = await cdp.call<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })
    // Its own about:blank first: a page opened before that is in place can crash the renderer.
    for (const end = Date.now() + BLANK_MS; Date.now() < end; await Bun.sleep(10)) {
      const h = await cdp.call<History>('Page.getNavigationHistory', {}, sessionId).catch(() => undefined)
      if (h?.entries[h.currentIndex]?.url) return { target: targetId, session: sessionId }
    }
    void quiet(cdp.call('Target.closeTarget', { targetId }))
    throw new Error('Chrome opened no tab')
  }

  // The project's Chrome with a place for one more tab.
  async function browserOf(project: ProjectId) {
    for (;;) {
      if (stopped) throw new HostError('disconnected', 'this hostd stops')
      await clearing.get(project)
      let b = browsers.get(project)
      if (!b) {
        browsers.set(project, (b = launch(project)))
        b.catch(() => browsers.get(project) === b && browsers.delete(project))
      }
      const x = await b
      if (!x.closing) return (x.held++, x)
      await x.gone
    }
  }

  return {
    async open(project, size, url) {
      const b = await browserOf(project),
        leave = () => void (--b.held || b.close())
      const at = await page(b.cdp).catch((e: Error) => {
        leave()
        throw e
      })
      const tab = createTab(b, at.target, at.session, size)
      b.tabs.set(at.target, tab)
      void tab.closed.then(() => (b.tabs.delete(at.target), leave()))
      await within(tab.ready, BLANK_MS, () => undefined).catch(() => {}) // closed says it if it is gone
      if (url) tab.act({ do: 'open', url })
      return tab
    },
    clear(project) {
      const was = clearing.get(project)
      if (was) return was
      const c = (async () => {
        const b = await browsers.get(project)?.catch(() => undefined)
        b?.close()
        await b?.gone
        await rm(profile(project), { recursive: true, force: true, maxRetries: 5 })
      })().finally(() => clearing.delete(project))
      clearing.set(project, c)
      return c
    },
    async profiles() {
      const all = await Promise.all(
        o.projects().map(async (project) => {
          const files = await readdir(profile(project), { recursive: true, withFileTypes: true }).catch(() => null)
          if (!files) return [] // none yet
          let bytes = 0
          for (const f of files)
            if (f.isFile()) bytes += (await stat(join(f.parentPath, f.name)).catch(() => null))?.size ?? 0 // a live Chrome drops files
          return [{ project, bytes }]
        }),
      )
      return all.flat()
    },
    sweep() {
      const live = new Set<string>(o.projects())
      let dirs: string[] = []
      try {
        dirs = readdirSync(o.dir)
      } catch {} // none yet
      for (const d of dirs)
        if (!live.has(d) && !browsers.has(d as ProjectId)) rmSync(join(o.dir, d), { recursive: true, force: true })
    },
    stop() {
      stopped = true
      for (const b of browsers.values())
        b.then(
          (x) => x.close(),
          () => {},
        )
    },
  }
}

let lastId = 0
function createTab(b: Browser, target: string, session: string, first: ScreenSize): Tab {
  const { cdp } = b,
    tell = (method: string, params: object = {}) => void quiet(cdp.call(method, params, session))
  const views = new Set<Viewer>(),
    ended = Promise.withResolvers<void>()
  let size = first,
    over = false,
    loading = false,
    field: ScreenState['field'] = '',
    asked = '', // the last address opened here
    state: ScreenState | undefined

  // The picture. shown: the newest frame, sent or not. unacked: its ack waits until a viewer took it, so Chrome draws
  // no faster than they read; a frame never acked would stop the screencast.
  let shown: string | undefined,
    unacked: Frame | undefined,
    still: Uint8Array | undefined, // of shown
    scale = 1, // of the page in its picture: a phone's page with no layout for it is shown smaller, whole
    shownAt = 0, // when Chrome drew the newest frame
    version = 0, // a frame or an input: a screenshot begun before it is old
    gapMs = REST_MS, // between two stills of a page that moves by itself (a ticker): longer each time, till an input
    nextAt = 0, // no still before
    resting: Timer | undefined
  let taking = false // a screenshot

  const ack = (f: Frame) => tell('Page.screencastFrameAck', { sessionId: f.sessionId })
  const took = () => {
    if (unacked) ack(unacked)
    unacked = undefined
  }
  const json = (x: unknown) => new TextEncoder().encode(JSON.stringify(x))
  // Whether a viewer needs pictures: always, unless it has the page's content and that says it all.
  const pictures = (v: Viewer) => !v.dom?.live || v.dom.islands
  const tiled = (v: Viewer) => v.ahead && !v.dom?.live
  const pump = (v: Viewer) => {
    if (over || !views.has(v) || !v.room()) return
    if (v.unsaid) logged()
    if (v.here !== undefined && !v.busy) {
      // a picture that its encoder still has is of the place before
      v.out(SCREEN_FRAME.here, json(v.here))
      v.here = undefined
    }
    if (v.untold && state) {
      v.untold = false
      v.out(SCREEN_FRAME.state, json(state))
    }
    if (v.copied && v.room()) {
      v.out(SCREEN_FRAME.copied, v.copied)
      v.copied = undefined
    }
    const changes = v.dom && v.room() && mirror.changes(v.dom)
    if (changes) v.out(...changes)
    if (!pictures(v)) {
      const file = v.room() && mirror.file(v.dom!)
      return void (file && v.out(...file))
    }
    if (v.busy || v.rolls || !v.room()) return
    if (v.late && shown) {
      v.late = v.sharp = false
      const jpeg = shown
      took()
      if (!v.h264) return v.out(SCREEN_FRAME.jpeg, Buffer.from(jpeg, 'base64'))
      v.busy = true
      void b
        .helper<string>('feed', v.id, avc(size), jpeg)
        .then(
          (x) => {
            if (!views.has(v)) return
            if (x) v.out(x[0] === 'K' ? SCREEN_FRAME.key : SCREEN_FRAME.delta, Buffer.from(x.slice(1), 'base64'))
            else v.late = true // the rate control dropped it: again, or a last frame would never show
          },
          () => {
            v.h264 = false // no encoder for this size here
            v.late = true
          },
        )
        .finally(() => {
          v.busy = false
          if (views.has(v)) pump(v)
          else forget(v)
        })
    } else if (!v.late && still && !v.sharp) {
      v.sharp = true
      v.out(SCREEN_FRAME.still, still)
    } else if (v.dom?.live) {
      const file = mirror.file(v.dom)
      if (file) v.out(...file)
    } else if (v.ahead) further(v)
  }
  // The content around, after all that shows now: one frame at a time, so that a click's picture waits for one at most.
  const further = (v: Viewer) => {
    const a = ahead.now
    if (a !== v.told) {
      v.told = a
      v.has = new Set(a?.told.tiles.filter((t) => v.has.has(t)))
      return v.out(SCREEN_FRAME.ahead, json(a?.told ?? null))
    }
    const next = a && [...a.tiles.keys()].find((t) => !v.has.has(t))
    if (!next) return
    v.has.add(next)
    v.out(SCREEN_FRAME.tile, screenTile(next, a.tiles.get(next)!))
  }
  const arrived = (v: Viewer) => {
    if (!v.rolled) return
    v.here = v.rolled.n
    v.rolled = undefined
    v.rolls = false
    v.late = true
    pump(v)
    rest()
  }
  const uncut = () => void quiet(b.helper('uncut', target))
  const ahead = createAhead({
    call: (method, params) => cdp.call(method, params, session),
    async cut(tiles, content) {
      const cut = await b.helper<string[]>('cut', target, content ? JSON.stringify(content) : '', ...tiles)
      if (over || ![...views].some(tiled)) uncut()
      return cut
    },
  })
  let looks: Timer | undefined,
    looking = false
  const look = async () => {
    clearTimeout(looks)
    const wants = [...views].filter(tiled)
    if (looking || over || !wants.length || wants.some((v) => v.rolls && Date.now() - v.rollsAt < ROLL_MAX_MS)) return
    if (!size.touch || scale !== 1) ahead.forget()
    else {
      looking = true
      const wait = await ahead.look().catch(() => ahead.forget())
      looking = false
      if (wait) looks = setTimeout(() => void look(), wait)
    }
    for (const v of wants) pump(v)
  }
  // Where the pins stand, for those who follow some: again after each new picture. While a page loads, one that is not
  // there yet is not gone.
  const mirror = createMirror({
    call: (method, params = {}) => cdp.call(method, params, session),
    frame: target,
    fonts: b.fonts,
    pump() {
      for (const v of views) if (pictures(v) && !v.wants) v.late = true
      for (const v of views) if (!(v.wants = pictures(v))) v.rolls = false // no picture waits for its scroll
      casted()
      for (const v of views) pump(v)
    },
    stirred: () => follow(),
  })
  let world: number | undefined, // the page's isolated one
    following: Timer | undefined,
    followed = true // no look is under way
  const pins = createPins({ call: (method, params) => cdp.call(method, params, session), world: () => world })
  const follow = (soon = PINS_MS) => {
    if (![...views].some((v) => v.pins.length)) return
    following ??= setTimeout(async () => {
      following = undefined
      if (!followed) return follow() // one look at a time: a slow page gets no pile of them
      followed = false
      let late = false
      await Promise.all(
        [...views].map(async (v) => {
          const list = v.pins,
            r = list.length && (await within(pins.pins(list), SHOT_MS, () => undefined))
          if (!r || v.pins !== list || !views.has(v)) return
          const at = r.places
          late ||= r.late
          const told = JSON.stringify(loading ? Object.fromEntries(Object.entries(at).filter(([, r]) => r)) : at)
          if (told === v.pinned) return
          v.pinned = told
          v.out(SCREEN_FRAME.pins, new TextEncoder().encode(told)) // small, one in PINS_MS: no wait for room
        }),
      )
      followed = true
      if (late) follow(PINS_LATE_MS)
    }, soon)
  }
  let logging: Timer | undefined
  const logged = (soon = LOGS_MS) => {
    if (!views.size) return
    logging ??= setTimeout(() => {
      logging = undefined
      const errors = hands.errors()
      for (const v of views) {
        if ((v.unsaid = !v.room())) continue // pump asks again
        const first = v.line === 0,
          r = v.line === undefined ? undefined : hands.linesFrom(v.line)
        if (errors === v.errors && !first && !r?.lines.length) continue
        v.errors = errors
        if (r) v.line = r.next || -1 // -1: told that there is none yet
        const x: ScreenLogs = { errors, ...(r && { lines: r.lines, ...(first && { all: true }) }) }
        v.out(SCREEN_FRAME.logs, json(x))
      }
    }, soon)
  }
  const forget = (v: Viewer) => void quiet(b.helper('drop', v.id))
  const show = (f: Frame) => {
    took() // the one passed over
    // a frame from before a change of size may come after it: a mouse's page is always at 1
    scale = (size.touch && f.metadata.pageScaleFactor) || 1
    unacked = f
    shown = f.data
    still = undefined
    version++
    for (const v of views) v.late = true
    for (const v of views) landed(v) ? arrived(v) : pump(v)
    rest()
    follow()
  }
  // a screenshot makes frames of what is shown already: Chrome gives the same bytes for the same picture
  const came = (f: Frame) => {
    shownAt = f.metadata.timestamp * 1000
    if (f.data !== shown) return show(f)
    ack(f)
    for (const v of views) if (landed(v)) arrived(v)
  }
  const landed = (v: Viewer) => !!v.rolled && shownAt >= v.rolled.at
  const rest = () => {
    clearTimeout(resting)
    resting = setTimeout(() => void sharpen(), Math.max(REST_MS, nextAt - Date.now()))
  }
  const sharpen = async () => {
    if (over || !casting) return
    if (taking || Date.now() < nextAt) return rest()
    taking = true
    const at = version
    gapMs = Math.min(gapMs * 2, GAP_MAX_MS)
    nextAt = Date.now() + gapMs
    const shot = await within(capture({ quality: 60, optimizeForSpeed: true }), SHOT_MS, () => undefined).catch(
      () => undefined,
    )
    taking = false
    if (!shot || at !== version) return rest()
    still = Buffer.from(shot.data, 'base64')
    for (const v of views) pump(v)
    void look()
  }

  let casts = 0,
    casting = false
  // Chrome draws pictures only while a viewer needs some.
  const casted = () => {
    const want = [...views].some(pictures)
    if (want === casting || over) return
    casting = want
    if (want) {
      // nobody saw what came since: the first frame of a new screencast is the page as it is
      shown = still = undefined
      version++
      return cast()
    }
    casts++
    clearTimeout(resting)
    took()
    tell('Page.stopScreencast')
  }
  const cast = () => {
    const n = ++casts
    tell('Page.stopScreencast') // Chrome refuses a second one, and the first keeps the size it began with
    const start = { format: 'jpeg', quality: 90, maxWidth: size.width, maxHeight: size.height }
    // refused while a page takes another's place: without a new try no frame would come any more
    cdp.call('Page.startScreencast', start, session).catch(() => {
      setTimeout(() => void (!over && casting && n === casts && cast()), RETELL_MS)
    })
  }
  let sizings = 0
  const resize = (s: ScreenSize) => {
    size = s
    sizings++
    ahead.forget()
    if (!s.touch) scale = 1
    tell('Emulation.setDeviceMetricsOverride', {
      width: s.width,
      height: s.height,
      deviceScaleFactor: SCREEN_SCALE,
      mobile: s.touch,
    })
    tell('Emulation.setTouchEmulationEnabled', { enabled: s.touch, maxTouchPoints: s.touch ? 5 : 1 })
    tell('Emulation.resetPageScaleFactor') // else a page with no layout for a phone may stay cut, not shown smaller
    if (casting) cast()
    void told()
  }

  // Chrome keeps the size a screenshot began with and puts it back after it: a size set meanwhile is set again.
  let taken: Promise<unknown> = Promise.resolve()
  const capture = (o: { quality: number; optimizeForSpeed?: true }) => {
    const was = sizings,
      shot = cdp.call<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', ...o }, session)
    taken = shot.catch(() => undefined).then(() => void (!over && sizings !== was && resize(size)))
    return shot
  }

  const history = () => cdp.call<History>('Page.getNavigationHistory', {}, session)
  const told = async () => {
    const h = await history().catch(() => undefined),
      now = h?.entries[h.currentIndex]
    if (over) return
    if (!h || !now) return void setTimeout(() => void told(), RETELL_MS) // refused while a page takes another's place
    const { width, height, touch } = size
    const next: ScreenState = {
      url: now.url === 'about:blank' ? '' : now.url,
      title: now.title,
      loading,
      back: h.currentIndex > 0,
      forward: h.currentIndex < h.entries.length - 1,
      width,
      height,
      touch,
      field,
      codec: avc(size),
    }
    if (Bun.deepEquals(next, state)) return
    state = next
    for (const v of views) v.untold = true
    for (const v of views) pump(v)
  }
  const open = (url: string) => {
    asked = url
    tell('Page.navigate', { url })
  }

  let pressed: 'left' | 'middle' | 'right' | undefined // a viewer cut in the middle of a press never lets go
  // Chrome counts an input's place in the page's own pixels, a viewer in the picture's.
  const place = (a: { x: number; y: number }) => ({ x: a.x / scale, y: a.y / scale })
  const pointer = ({ type, x, y, button = 'left', clicks = 1, mods = 0 }: ScreenAct & { do: 'pointer' }) => {
    if (type === 'down' && pressed) pointer({ do: 'pointer', type: 'up', x, y, button: pressed })
    if (size.touch) {
      if (type !== 'down' && !pressed) return // a finger touches nothing between two taps
      pressed = type === 'up' || type === 'cancel' ? undefined : 'left'
      return tell('Input.dispatchTouchEvent', {
        type: { down: 'touchStart', move: 'touchMove', up: 'touchEnd', cancel: 'touchCancel' }[type],
        touchPoints: !pressed ? [] : [place({ x, y })],
        modifiers: mods,
      })
    }
    if (type === 'cancel') return void (pressed && pointer({ do: 'pointer', type: 'up', x, y, button: pressed }))
    if (type !== 'move') pressed = type === 'down' ? button : undefined
    const holds = type === 'move' ? pressed : button
    tell('Input.dispatchMouseEvent', {
      type: { down: 'mousePressed', move: 'mouseMoved', up: 'mouseReleased' }[type],
      ...place({ x, y }),
      button: holds ?? 'none',
      buttons: pressed ? { left: 1, right: 2, middle: 4 }[pressed] : 0,
      clickCount: type === 'move' ? 0 : clicks,
      modifiers: mods,
    })
  }
  // All in the order it came: what is done after a scroll lands where that ended.
  let line = Promise.resolve(),
    waiting = 0,
    rolling: { v: Viewer; a: Wheel } | undefined // a wheel that waits, with nothing after it
  const inLine = (f: () => unknown) => {
    rolling = undefined
    waiting++
    line = line
      .then(f)
      .catch(() => {})
      .then(() => void waiting--)
  }
  // A press on a viewer's own drawing goes to the element it was aimed at, wherever that is by now, or nowhere.
  let shift: { x: number; y: number } | null | undefined // what the rest of that press moves by; null: it goes nowhere
  const aimed = async (a: ScreenAct & { do: 'pointer' }) => {
    if (a.type === 'down') {
      const was = page,
        at = place(a),
        to = a.el && (await within(mirror.find(a.el, at), SHOT_MS, () => null).catch(() => null))
      if (was !== page) return
      shift = a.el ? to && { x: (to.x - at.x) * scale, y: (to.y - at.y) * scale } : undefined
    }
    const by = shift
    if (a.type === 'up' || a.type === 'cancel') shift = undefined
    if (by !== null) done(by ? { ...a, x: a.x + by.x, y: a.y + by.y } : a)
  }
  let page = 0 // counts the human's own ways to another page
  const act = (a: ScreenAct) => {
    rolling = undefined
    if (a.do === 'open' || a.do === 'go') {
      // a page that hangs must not hold its own way out; what still waits was meant for that page
      page++
      shift = undefined
      return done(a)
    }
    if (!waiting && !(a.do === 'pointer' && (a.el || shift !== undefined))) return done(a)
    const was = page
    inLine(() => {
      // a size is the screen's, and a button that is down must come up
      const stays = a.do === 'size' || (a.do === 'pointer' && pressed && (a.type === 'up' || a.type === 'cancel'))
      if (was === page || stays) return a.do === 'pointer' ? aimed(a) : done(a)
    })
  }
  const stirred = () => {
    version++
    gapMs = REST_MS
    nextAt = Date.now() + IDLE_MS
  }
  const wheeled = (a: Pick<Wheel, 'x' | 'y' | 'dx' | 'dy' | 'mods'>) => ({
    type: 'mouseWheel',
    ...place(a),
    deltaX: a.dx,
    deltaY: a.dy,
    modifiers: a.mods ?? 0,
  })
  const done = (a: ScreenAct) => {
    // a mouse that only passes: what it changes comes as a frame
    if (a.do !== 'pointer' || a.type !== 'move' || pressed) stirred()
    switch (a.do) {
      case 'open':
        return open(a.url)
      case 'go':
        if (a.to === 'reload') return tell('Page.reload')
        if (a.to !== 'back' && a.to !== 'forward') return
        return void history().then(
          (h) => {
            const to = h.entries[h.currentIndex + (a.to === 'back' ? -1 : 1)]
            if (to) tell('Page.navigateToHistoryEntry', { entryId: to.id })
          },
          () => {},
        )
      case 'size':
        return resize(a)
      case 'pointer':
        return pointer(a)
      case 'wheel':
        return tell('Input.dispatchMouseEvent', wheeled(a))
      case 'key':
        return tell('Input.dispatchKeyEvent', {
          type: a.type === 'up' ? 'keyUp' : a.text ? 'keyDown' : 'rawKeyDown',
          key: a.key,
          code: a.code,
          windowsVirtualKeyCode: a.keyCode,
          ...(a.type === 'down' && a.text && { text: a.text }),
          modifiers: a.mods ?? 0,
        })
      case 'text':
        return tell('Input.insertText', { text: a.text })
    }
  }

  const hands = createHands({
    call: (method, params) => cdp.call(method, params, session),
    main: target,
    act: (a) => act(a),
    picture: (p) => ({ x: p.x * scale, y: p.y * scale }),
    middle: () => ({ x: size.width / 2, y: size.height / 2 }),
    logged: () => logged(),
  })
  const answered = <T>(p: Promise<T>) =>
    within(p, AGENT_MS, () => {
      throw new Error('the page does not answer')
    })

  cdp.hear(session, (method, params) => {
    if (method === 'Page.screencastFrame') return came(params as Frame)
    ahead.hear(method, params, target)
    hands.hear(method, params)
    mirror.net(method, params)
    if (method === 'Runtime.executionContextCreated') {
      const { context: c } = params as { context: { id: number; name: string; auxData?: { frameId?: string } } }
      if (c.name === 'duckdock' && c.auxData?.frameId === target) world = c.id
    }
    if (method === 'Page.frameStartedLoading' || method === 'Page.frameStoppedLoading') {
      if ((params as { frameId: string }).frameId !== target) return // a frame within the page; its own has the tab's id
      loading = method === 'Page.frameStartedLoading'
      follow()
      void told()
    } else if (method === 'Page.javascriptDialogOpening') {
      // shortcut: nobody is asked; a dialog left open would freeze the page. When the viewer can show one, ask it.
      const { type, message } = params as { type: string; message: string },
        accept = type === 'alert' || type === 'beforeunload'
      tell('Page.handleJavaScriptDialog', { accept })
      hands.dialog(type, message, accept)
    } else if (method === 'Runtime.bindingCalled') {
      const { name, payload } = params as { name: string; payload: string }
      if (name !== FIELD) return void mirror.hear(name, payload)
      if (payload === 'moved') return void (ahead.moved(), [...views].forEach(pump))
      field = payload === 'text' || payload === 'secret' ? payload : ''
      void told()
    } else if (method === 'Page.windowOpen') {
      const { url, userGesture } = params as { url: string; userGesture: boolean }
      if (userGesture && /^https?:/.test(url)) open(url)
    }
  })
  tell('Page.enable')
  // A caret that blinks is a new picture twice a second, and a page with a field in focus would never rest.
  // Answered before the first page: a page that begins earlier tells no request of its start.
  const ready = Promise.all([
    cdp.call('Runtime.enable', {}, session), // else no word of the binding
    cdp.call('Log.enable', {}, session),
    cdp.call('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 }, session), // never the bodies
  ])
  tell('Runtime.addBinding', { name: FIELD, executionContextName: 'duckdock' })
  tell('Page.addScriptToEvaluateOnNewDocument', { source: IN_PAGE, worldName: 'duckdock' })
  tell('Emulation.setFocusEmulationEnabled', { enabled: true }) // else a field in it shows no caret and takes no key
  resize(first)

  const lost = () => {
    if (over) return
    over = true
    clearTimeout(resting)
    clearTimeout(looks)
    clearTimeout(following)
    clearTimeout(logging)
    if (ahead.now) uncut()
    cdp.unhear(session)
    ended.resolve()
  }
  return {
    view({ codecs, ahead: own = false, dom }, room, out) {
      const v: Viewer = {
        id: ++lastId,
        h264: b.h264 && codecs.includes('h264'),
        room,
        out,
        untold: true,
        late: true,
        busy: false,
        sharp: false,
        wants: true,
        fonts: new Set(dom),
        ahead: own,
        has: new Set(),
        rolls: false,
        rollsAt: 0,
        pins: [],
        pinned: '',
        errors: -1, // a viewer that comes again may still show the last page's
        unsaid: false,
      }
      views.add(v)
      logged(0)
      if (dom) v.dom = mirror.read(v.fonts)
      casted()
      pump(v)
      if (own && still) void look() // the page rests: no new still will ask for it
      return {
        pump: () => pump(v),
        again() {
          v.late = true
          quiet(b.helper('again', v.id)).then(
            () => pump(v),
            () => {},
          )
        },
        scroll({ y, n, end, el }) {
          if (el !== undefined) {
            v.last = n
            return inLine(() => {
              const { dom } = v
              return dom && n === v.last && within(mirror.scroll(dom, { ...el, y, n }), SHOT_MS, () => undefined)
            })
          }
          version++
          gapMs = REST_MS
          nextAt = 0
          v.rolls = true
          v.rollsAt = Date.now()
          v.rolled = undefined
          v.last = n
          if (waiting && !end) return // the next one says it better
          inLine(async () => {
            const at = await ahead.roll(y)
            if (!end || n !== v.last) return
            v.rolled = { n, at }
            if (landed(v) || !pictures(v)) return arrived(v)
            setTimeout(() => v.rolled?.n === n && arrived(v), LANDED_MS)
          })
        },
        wheel(a) {
          stirred()
          const was = rolling?.v === v ? rolling.a : undefined
          // a page slower than the wheel gets several of one element as one
          if (was?.to!.id === a.to!.id) return void Object.assign(was!, a, { dx: was!.dx + a.dx, dy: was!.dy + a.dy })
          const w = { ...a }
          inLine(() => {
            if (rolling?.a === w) rolling = undefined
            if (!v.dom) return done(w)
            const turn = () => cdp.call('Input.dispatchMouseEvent', wheeled(w), session)
            return within(mirror.scroll(v.dom, w.to!, turn), SHOT_MS, () => undefined)
          })
          rolling = { v, a: w }
        },
        copy(n) {
          const contextId = world // this page's: none of the next one
          inLine(async () => {
            const r = await within(
              cdp.call<{ result: { value?: string } }>(
                'Runtime.evaluate',
                { expression: COPY, contextId, returnByValue: true },
                session,
              ),
              SHOT_MS,
              () => undefined,
            ).catch(() => undefined)
            v.copied = json({ n, text: r?.result.value ?? '' })
            pump(v)
          })
        },
        at({ n, do: _, ...a }) {
          const tell = (found?: ScreenSpot['found']) => views.has(v) && v.out(SCREEN_FRAME.at, json({ n, found }))
          within(pins.at(a, { ...size, scale }), SHOT_MS, () => undefined).then(tell, () => tell())
        },
        dom(on) {
          if (on === !!v.dom) return
          if (v.dom) mirror.leave(v.dom)
          v.dom = on ? mirror.read(v.fonts) : undefined
          v.late = true
          casted()
          pump(v)
          void look()
        },
        logs(on) {
          v.line = on ? 0 : undefined
          if (on) logged(0)
        },
        pins(list) {
          v.pins = list
          v.pinned = ''
          follow(0)
        },
        end() {
          views.delete(v)
          if (!v.busy) forget(v)
          if (v.ahead && ![...views].some((x) => x.ahead)) (ahead.stop(), uncut())
          if (v.dom) mirror.leave(v.dom)
          casted()
          if (!views.size) clearTimeout(looks)
        },
      }
    },
    act,
    tree: (clean, under) => answered(hands.tree(clean, under)),
    logs: hands.logs,
    async hand(a, go) {
      let late = false
      const act = async () => {
        if (size.touch) {
          // the frames tell it only while somebody looks
          const m = await cdp.call<{ cssVisualViewport: { scale: number } }>('Page.getLayoutMetrics', {}, session)
          scale = m.cssVisualViewport.scale || 1
        }
        await hands.act(a, (at) => {
          if (late) throw new Error('too late') // the agent was told that nothing answers: it may do it again
          go(at)
        })
      }
      await answered(act()).finally(() => (late = true))
    },
    async shot() {
      const shot = await within(capture({ quality: 80 }), SHOT_MS, () => undefined).catch(() => undefined)
      if (!shot) return
      return new Bun.Image(Buffer.from(shot.data, 'base64'))
        .resize(size.width, size.height)
        .jpeg({ quality: 70 })
        .bytes()
    },
    start: () => Promise.reject(new Error('this screen is a browser: give url. device_open starts an app on a device')),
    async open(url) {
      asked = url
      const r = await within(
        cdp.call<{ errorText?: string }>('Page.navigate', { url }, session),
        LOAD_MS,
        () => undefined,
      )
      if (r?.errorText) throw new Error(`the page did not load: ${r.errorText}`)
    },
    async settled() {
      await Bun.sleep(SHOWS_MS)
      for (const end = Date.now() + LOAD_MS; loading && !over && Date.now() < end;) await Bun.sleep(50)
      await within(taken, SHOT_MS, () => undefined)
      const h = await answered(history()),
        now = h.entries[h.currentIndex],
        { width, height, touch } = size
      return { url: hushed(now?.url ?? ''), title: now?.title ?? '', loading, width, height, touch }
    },
    url: () => state?.url || asked,
    changed: () => void told(),
    close() {
      quiet(cdp.call('Target.closeTarget', { targetId: target })).catch(() => {})
      lost()
    },
    lost,
    ready,
    closed: ended.promise,
  }
}

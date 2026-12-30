// The screens of this host's workspaces, one each, and their viewers (screen.attach). What a screen is (a page in
// Chrome, screens/web.ts; an Android device, screens/android.ts; an iOS simulator, screens/ios.ts) is behind ScreenPort. Here: who looks at it, how much of it is on the way to each, and when it
// closes.
import { lineBuffer } from '../../lib/lines.ts'
import { limits } from '../../node/limits.ts'
import {
  HostError,
  type Params,
  type ProjectId,
  type Result,
  SCREEN_FRAME,
  SCREEN_SIZES,
  type ScreenAgent,
  type ScreenAt,
  type ScreenDevice,
  type ScreenDo,
  type ScreenFrameKind,
  type ScreenInput,
  type ScreenLog,
  type ScreenPage,
  screenFrame,
  type SessionId,
  type Workspace,
  type WorkspaceId,
} from '../../protocol.ts'
import { asWorkspaceId } from '../../protocol/ids.ts'
import { screenInput } from '../../schema/params/screen.ts'
import { parse } from '../../schema/settings.ts'
import type { End } from '../splice.ts'

export type ScreenSize = Pick<Params<'screen.attach'>, 'width' | 'height' | 'touch'>
export type ScreenAct = Exclude<
  ScreenInput,
  { do: 'ack' | 'again' | 'scroll' | 'take' | 'at' | 'pins' | 'logs' | 'dom' | 'copy' }
>
export interface View {
  pump(): void // there is room again
  again(): void // the next frame is a key frame, sent now
  scroll(to: { y: number; n: number; end: boolean; el?: { doc: string; id: number } }): void // this viewer's own: it takes no picture till its end
  wheel?(a: Extract<ScreenInput, { do: 'wheel' }>): void // likewise, in a drawn page
  copy?(n: number): void // a page's: a copied frame
  at(a: ScreenAt): void // what is there: an at frame
  dom?(on: boolean): void // a page's: its content, or pictures
  logs(on: boolean): void // the page's log too: logs frames; the count of errors goes without it
  pins(list: Extract<ScreenInput, { do: 'pins' }>['list']): void // to follow: pins frames
  end(): void
}
export type Clean = <T>(v: T) => T
export interface Screen {
  // room: whether out may be called with a picture now. A state waits for it too.
  view(
    takes: Pick<Params<'screen.attach'>, 'codecs' | 'ahead' | 'dom'>,
    room: () => boolean,
    out: (kind: ScreenFrameKind, data: Uint8Array) => void,
  ): View
  act(a: ScreenAct): void
  // An agent's. go: called right before each input, with its place in the picture; it throws once the human has the screen.
  // clean: takes the secrets out, whatever it is given.
  tree(clean: Clean, under?: string): Promise<string>
  target?(a: ScreenDo): Promise<{ sig: string; label: string }> // a device's: what the act would hit now
  shot(): Promise<Uint8Array | undefined> // a JPEG, a pixel for a CSS pixel; none: the page changes right now
  logs(clean: Clean): ScreenLog[] | Promise<ScreenLog[]>
  hand(a: ScreenDo, go: (at?: ScreenAgent['at']) => void): Promise<void>
  open(url: string): Promise<void> // rejects with why the page did not load
  start(app: string): Promise<void> // a device's app, by its package
  settled(): Promise<ScreenPage> // once what was done shows and the page has loaded, or not in time
  url(): string // '': nothing opened yet
  close(): void
  closed: Promise<void> // by close, by itself, or with its browser
}
interface ScreenPort {
  open(project: ProjectId, size: ScreenSize, url: string, device?: string): Promise<Screen>
  clear(project: ProjectId): Promise<void> // ends its screens and drops its profile
  sweep(): void // drops what a removed project left
  stop(): void
}

// The host's pages, a profile for each project.
export interface PagePort extends ScreenPort {
  profiles(): Promise<Result<'screen.profiles'>>
}

// The host's devices: a screen is one of them, whatever the project and the size.
export interface DevicePort extends ScreenPort {
  list(): Promise<ScreenDevice[]>
}

// Those of all kinds; a device's id starts with its kind.
export function devicesOf(kinds: Record<string, DevicePort>): DevicePort {
  const all = Object.values(kinds)
  return {
    // a kind whose tool fails hides no other
    list: async () =>
      (await Promise.allSettled(all.map((k) => k.list()))).flatMap((r) => (r.status === 'fulfilled' ? r.value : [])),
    async open(project, size, url, device = '') {
      const kind = Object.entries(kinds).find(([k]) => device.startsWith(`${k}:`))?.[1]
      if (!kind) throw new HostError('absent', `no device ${device}`)
      return kind.open(project, size, url, device)
    },
    clear: async (project) => void (await Promise.all(all.map((k) => k.clear(project)))),
    sweep: () => all.forEach((k) => k.sweep()),
    stop: () => all.forEach((k) => k.stop()),
  }
}

// An agent's call on its workspace's screen.
type At<M extends 'screen.look' | 'screen.logs' | 'screen.open' | 'screen.act'> = Omit<
  Params<M>,
  'token' | 'description' | 'device'
> & { workspace: WorkspaceId; by: SessionId; ask?: DeviceSay } // ask: the call is for the device
// The human's word on a call for the device, by its name; element: what it would hit. It throws on a no.
type DeviceSay = (device: string, element?: string) => Promise<void>

// On the way to a viewer, unacked: past it, a new picture waits, and only the newest one goes then. Bytes, as a slow
// network's queue is what makes a click late; two frames always, else a far viewer gets one a round trip.
const WAY_BYTES = 48 << 10,
  WAY_FRAMES = 30
const LINE = 1 << 20 // a viewer's longest line

export function createScreens(o: {
  port: PagePort
  devices: DevicePort
  workspace(id: WorkspaceId): Workspace // throws unless it can take a screen now (a branch switch: not now)
  live(id: WorkspaceId): boolean // there, and not archived
  idleMs(): number // a screen with no viewer closes after it, and its Chrome with the last one
}) {
  type Entry = {
    screen: Promise<Screen>
    views: number
    idleAt: number
    turn: Promise<unknown> // the agents' calls, one at a time
    humanAt: number // the human's last input
    agent: ScreenAgent | null // it has the screen now
    over?: Timer // that ends
    tell: Set<() => void> // the viewers', of agent
  }
  // A workspace has a page, and a screen of each device that the human opened in it.
  type Key = `${WorkspaceId} ${string}`
  const keyOf = (id: WorkspaceId, device = ''): Key => `${id} ${device}`
  const open = new Map<Key, Entry>(),
    urls = new Map<Key, string>(), // where a closed screen was: the next one opens there
    used = new Map<WorkspaceId, string>(), // the device used last, '': the page. An agent's calls go there
    seen = new Map<SessionId, Key>(), // the screen that an agent looked at or opened last: its refs and places are of it
    given = new Map<WorkspaceId, string>() // the device that the human opened last: an agent gets no other
  // at: where a new one opens
  const entry = (w: Workspace, size: ScreenSize, device: string, to?: string): Entry => {
    used.set(w.id, device)
    const key = keyOf(w.id, device),
      at = to ?? urls.get(key) ?? '',
      was = open.get(key)
    if (was) return was
    const e: Entry = {
      screen: device ? o.devices.open(w.projectId, size, '', device) : o.port.open(w.projectId, size, at),
      views: 0,
      idleAt: Date.now(),
      turn: Promise.resolve(),
      humanAt: 0,
      agent: null,
      tell: new Set(),
    }
    open.set(key, e)
    const forget = () => void (open.get(key) === e && open.delete(key))
    e.screen.then((s) => s.closed.then(() => (urls.set(key, s.url()), forget())), forget)
    return e
  }

  const hand = (e: Entry, agent: ScreenAgent | null) => {
    clearTimeout(e.over)
    if (agent) (e.over = setTimeout(() => hand(e, null), limits.screenAgentMs)).unref()
    if (!agent && !e.agent) return
    e.agent = agent
    for (const f of e.tell) f()
  }
  const human = (e: Entry) => {
    e.humanAt = Date.now()
    hand(e, null)
  }
  const free = (e: Entry) => {
    const ms = e.humanAt + limits.screenHumanMs - Date.now()
    if (ms > 0)
      throw new HostError(
        'busy',
        `the human uses the screen now: nothing was done. Try again in ${Math.ceil(ms / 1000)} s, and look at the page first`,
      )
  }
  // An agent's call, after the ones before it.
  const inTurn = <T>(e: Entry, f: (s: Screen) => Promise<T>): Promise<T> => {
    e.idleAt = Date.now()
    const r = e.turn.then(async () => f(await e.screen)).finally(() => (e.idleAt = Date.now()))
    e.turn = r.catch(() => {})
    return r
  }
  const moved = () =>
    new HostError(
      'stale',
      'another screen is open here now: nothing was done. screen_act acts on the web page, device_act on the device. To change the screen, call screen_open or device_open; then screen_look',
    )
  const deviceOf = (id: WorkspaceId) => {
    const device = given.get(id)
    if (!device)
      throw new HostError('refused', 'the human opened no device here: ask them to open one on the Screen tab')
    return device
  }
  const nameOf = async (device: string) => (await o.devices.list()).find((d) => d.id === device)?.name ?? device
  const there = (id: WorkspaceId, by?: SessionId) => {
    const w = o.workspace(id),
      key = keyOf(w.id, used.get(w.id)),
      e = open.get(key)
    if (!e) throw new HostError('absent', "no page is open on the workspace's screen: screen_open opens one")
    if (by) seen.set(by, key)
    return e
  }

  async function run(e: Entry, screen: Screen, takes: Parameters<Screen['view']>[0], end: End) {
    let seq = 0,
      videos = 0,
      bytes = 0
    const way: { seq: number; size: number }[] = [],
      room = () => way.length < 2 || (way.length < WAY_FRAMES && bytes < WAY_BYTES)
    let view: View | undefined, tell: (() => void) | undefined
    try {
      await new Promise((r) => setImmediate(r)) // the call's answer goes first
      const out = (kind: ScreenFrameKind, data: Uint8Array) => {
        way.push({ seq: ++seq, size: data.length })
        bytes += data.length
        const video = kind === SCREEN_FRAME.key || kind === SCREEN_FRAME.delta ? ++videos : 0
        void end.write(screenFrame({ kind, seq, video, data })) // room bounds what waits
      }
      view = screen.view(takes, room, out)
      tell = () => out(SCREEN_FRAME.agent, new TextEncoder().encode(JSON.stringify(e.agent))) // small and rare: no wait for room
      e.tell.add(tell)
      if (e.agent) tell()
      void screen.closed.then(async () => (await end.end(), end.kill()))
      const lines = lineBuffer(LINE),
        dec = new TextDecoder()
      for await (const b of end.read)
        for (const l of lines.push(dec.decode(b, { stream: true }))) {
          const x = parse(screenInput, JSON.parse(l), '')
          if (x.do === 'ack') {
            while (way.length && way[0]!.seq <= x.seq) bytes -= way.shift()!.size
            view.pump()
            continue
          }
          if (x.do === 'again') {
            // what was on the way is lost: no ack of it comes
            bytes = way.length = 0
            view.again()
            continue
          }
          if (x.do === 'at') {
            view.at(x)
            continue
          }
          if (x.do === 'logs') {
            view.logs(x.on)
            continue
          }
          if (x.do === 'dom') {
            view.dom?.(x.on)
            continue
          }
          if (x.do === 'pins') {
            view.pins(x.list)
            continue
          }
          if (x.do === 'copy') {
            view.copy?.(x.n)
            continue
          }
          // a mouse that only passes over the page, and the tab's size, take nothing from an agent
          if (x.do !== 'size' && !(x.do === 'pointer' && x.type === 'move')) human(e)
          if (x.do === 'scroll') view.scroll(x)
          else if (x.do === 'wheel' && x.to && view.wheel) view.wheel(x)
          else if (x.do !== 'take') screen.act(x)
        }
    } catch {
      // a line that is no input: this viewer is cut, never quoted (it may hold what the human typed)
    } finally {
      view?.end()
      if (tell) e.tell.delete(tell)
      e.views--
      e.idleAt = Date.now()
      end.kill()
    }
  }

  return {
    // The screen, open: what then runs its stream on the viewer's connection.
    async attach({ workspace, codecs, ahead, dom, device = '', ...size }: Params<'screen.attach'>) {
      const w = o.workspace(workspace)
      if (device) given.set(w.id, device)
      const e = entry(w, size, device),
        first = !e.views++
      try {
        const screen = await e.screen
        if (first && !e.agent) screen.act({ do: 'size', ...size }) // an agent's page keeps the size it works at
        return (end: End) => void run(e, screen, { codecs, ahead, dom }, end)
      } catch (err) {
        e.views--
        throw err
      }
    },
    look: ({ workspace, by, ref, shot = true }: At<'screen.look'>, clean: Clean): Promise<Result<'screen.look'>> =>
      inTurn(there(workspace, by), async (s) => {
        const page = await s.settled(),
          tree = await s.tree(clean, ref),
          jpeg = shot ? await s.shot() : undefined
        return { page: clean(page), tree, ...(jpeg && { shot: Buffer.from(jpeg).toString('base64') }) }
      }),
    logs: ({ workspace, errors }: At<'screen.logs'>, clean: Clean): Promise<Result<'screen.logs'>> =>
      inTurn(there(workspace), async (s) => ({
        page: clean(await s.settled()),
        logs: (await s.logs(clean)).filter((l) => !errors || l.kind === 'error' || l.kind === 'failed'),
      })),
    async open({ workspace, by, url, app, ask, go, size }: At<'screen.open'>): Promise<ScreenPage> {
      const w = o.workspace(workspace),
        device = ask ? deviceOf(w.id) : ''
      if (ask) {
        await ask(await nameOf(device))
        if (given.get(w.id) !== device) throw moved()
      }
      if (!device && !url && !open.has(keyOf(w.id))) (used.set(w.id, ''), there(w.id))
      const e = entry(w, SCREEN_SIZES[size ?? 'computer'], device, url && '')
      seen.set(by, keyOf(w.id, device))
      return inTurn(e, async (s) => {
        if (!ask) free(e) // the human's yes is newer than their last touch
        hand(e, {})
        if (size) s.act({ do: 'size', ...SCREEN_SIZES[size] })
        if (app) await s.start(app)
        else if (url) await s.open(url)
        else if (go) s.act({ do: 'go', to: go })
        return s.settled()
      })
    },
    async act({ workspace, by, ask, ...a }: At<'screen.act'>): Promise<ScreenPage> {
      const mine = () => {
        const e = there(workspace),
          was = seen.get(by)
        if (open.get(keyOf(workspace, ask ? deviceOf(workspace) : '')) !== e || (was && open.get(was) !== e))
          throw moved()
        return e
      }
      const e = mine()
      if (!ask)
        return inTurn(e, async (s) => {
          free(e)
          await s.hand(a, (at) => (free(e), hand(e, at ? { at } : {})))
          return s.settled()
        })
      // The answer may take minutes: the act goes only where the human said yes to.
      const target = (s: Screen) => s.target!(a),
        was = await inTurn(e, target)
      await ask(await nameOf(deviceOf(workspace)), was.label)
      if (mine() !== e) throw moved()
      return inTurn(e, async (s) => {
        if ((await target(s)).sig !== was.sig)
          throw new HostError('stale', 'the screen changed before the human answered: nothing was done. Look again')
        await s.hand(a, (at) => hand(e, at ? { at } : {}))
        return s.settled()
      })
    },
    async clear({ project }: Params<'screen.clear'>) {
      await o.port.clear(project)
      return {}
    },
    profiles: () => o.port.profiles(),
    // Nobody looks for a while, or the workspace is archived or gone: the screen closes.
    tick() {
      const dead = (key: Key) => !o.live(asWorkspaceId(key.split(' ')[0]!))
      for (const key of urls.keys()) if (dead(key)) urls.delete(key)
      for (const [by, key] of seen) if (dead(key)) seen.delete(by)
      for (const m of [used, given]) for (const id of m.keys()) if (!o.live(id)) m.delete(id)
      for (const [key, e] of open)
        if (dead(key) || (!e.views && Date.now() - e.idleAt > o.idleMs()))
          e.screen.then(
            (s) => s.close(),
            () => {},
          )
      o.port.sweep()
    },
    devices: () => o.devices.list(),
    stop: () => (o.port.stop(), o.devices.stop()),
  }
}

// The screens of this host's workspaces, one each, and their viewers (screen.attach). What a screen is (a page in
// Chrome, screen-web.ts) is behind ScreenPort. Here: who looks at it, how much of it is on the way to each, and when it
// closes.
import { lineBuffer } from '../lines.ts'
import { screenInput } from '../params-screen-schema.ts'
import {
  HostError,
  type Params,
  type ProjectId,
  type Result,
  SCREEN_FRAME,
  SCREEN_SIZES,
  type ScreenAgent,
  type ScreenAt,
  type ScreenDo,
  type ScreenFrameKind,
  type ScreenInput,
  type ScreenLog,
  type ScreenPage,
  screenFrame,
  type Workspace,
  type WorkspaceId,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { limits } from './limits.ts'
import type { End } from './splice.ts'

export type ScreenSize = Pick<Params<'screen.attach'>, 'width' | 'height' | 'touch'>
export type ScreenAct = Exclude<ScreenInput, { do: 'ack' | 'again' | 'scroll' | 'take' | 'at' | 'pins' | 'logs' }>
export interface View {
  pump(): void // there is room again
  again(): void // the next frame is a key frame, sent now
  scroll(to: { y: number; n: number; end: boolean }): void // this viewer's own: it takes no picture till its end
  at(a: ScreenAt): void // what is there: an at frame
  logs(on: boolean): void // the page's log too: logs frames; the count of errors goes without it
  pins(list: Extract<ScreenInput, { do: 'pins' }>['list']): void // to follow: pins frames
  end(): void
}
export type Clean = <T>(v: T) => T
export interface Screen {
  // room: whether out may be called with a picture now. A state waits for it too.
  view(
    takes: Pick<Params<'screen.attach'>, 'codecs' | 'ahead'>,
    room: () => boolean,
    out: (kind: ScreenFrameKind, data: Uint8Array) => void,
  ): View
  act(a: ScreenAct): void
  // An agent's. go: called right before each input, with its place in the picture; it throws once the human has the screen.
  // clean: takes the secrets out, whatever it is given.
  tree(clean: Clean, under?: string): Promise<string>
  shot(): Promise<Uint8Array | undefined> // a JPEG, a pixel for a CSS pixel; none: the page changes right now
  logs(clean: Clean): ScreenLog[]
  hand(a: ScreenDo, go: (at?: ScreenAgent['at']) => void): Promise<void>
  open(url: string): Promise<void> // rejects with why the page did not load
  settled(): Promise<ScreenPage> // once what was done shows and the page has loaded, or not in time
  url(): string // '': nothing opened yet
  close(): void
  closed: Promise<void> // by close, by itself, or with its browser
}
export interface ScreenPort {
  open(project: ProjectId, size: ScreenSize, url: string): Promise<Screen>
  clear(project: ProjectId): Promise<void> // ends its screens and drops its profile
  sweep(): void // drops what a removed project left
  stop(): void
}

// An agent's call on its workspace's screen.
type At<M extends 'screen.look' | 'screen.logs' | 'screen.open' | 'screen.act'> = Omit<
  Params<M>,
  'token' | 'description'
> & { workspace: WorkspaceId }

// On the way to a viewer, unacked: past it, a new picture waits, and only the newest one goes then. Bytes, as a slow
// network's queue is what makes a click late; two frames always, else a far viewer gets one a round trip.
const WAY_BYTES = 48 << 10,
  WAY_FRAMES = 30
const LINE = 1 << 20 // a viewer's longest line

export function createScreens(o: {
  port: ScreenPort
  workspace(id: WorkspaceId): Workspace // throws unless it can take a screen now (a branch switch: not now)
  live(id: WorkspaceId): boolean // there, and not archived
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
  const open = new Map<WorkspaceId, Entry>(),
    urls = new Map<WorkspaceId, string>() // where a closed screen was: the next one opens there
  // at: where a new one opens
  const entry = (w: Workspace, size: ScreenSize, at = urls.get(w.id) ?? ''): Entry => {
    const was = open.get(w.id)
    if (was) return was
    const e: Entry = {
      screen: o.port.open(w.projectId, size, at),
      views: 0,
      idleAt: Date.now(),
      turn: Promise.resolve(),
      humanAt: 0,
      agent: null,
      tell: new Set(),
    }
    open.set(w.id, e)
    const forget = () => void (open.get(w.id) === e && open.delete(w.id))
    e.screen.then((s) => s.closed.then(() => (urls.set(w.id, s.url()), forget())), forget)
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
  const there = (id: WorkspaceId) => {
    const e = open.get(o.workspace(id).id)
    if (!e) throw new HostError('absent', "no page is open on the workspace's screen: screen_open opens one")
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
          if (x.do === 'pins') {
            view.pins(x.list)
            continue
          }
          // a mouse that only passes over the page, and the tab's size, take nothing from an agent
          if (x.do !== 'size' && !(x.do === 'pointer' && x.type === 'move')) human(e)
          if (x.do === 'scroll') view.scroll(x)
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
    async attach({ workspace, codecs, ahead, ...size }: Params<'screen.attach'>) {
      const e = entry(o.workspace(workspace), size),
        first = !e.views++
      try {
        const screen = await e.screen
        if (first && !e.agent) screen.act({ do: 'size', ...size }) // an agent's page keeps the size it works at
        return (end: End) => void run(e, screen, { codecs, ahead }, end)
      } catch (err) {
        e.views--
        throw err
      }
    },
    look: ({ workspace, ref, shot = true }: At<'screen.look'>, clean: Clean): Promise<Result<'screen.look'>> =>
      inTurn(there(workspace), async (s) => {
        const page = await s.settled(),
          tree = await s.tree(clean, ref),
          jpeg = shot ? await s.shot() : undefined
        return { page: clean(page), tree, ...(jpeg && { shot: Buffer.from(jpeg).toString('base64') }) }
      }),
    logs: ({ workspace, errors }: At<'screen.logs'>, clean: Clean): Promise<Result<'screen.logs'>> =>
      inTurn(there(workspace), async (s) => ({
        page: clean(await s.settled()),
        logs: s.logs(clean).filter((l) => !errors || l.kind === 'error' || l.kind === 'failed'),
      })),
    async open({ workspace, url, go, size }: At<'screen.open'>): Promise<ScreenPage> {
      const w = o.workspace(workspace)
      if (!url && !open.has(w.id)) there(w.id)
      const e = entry(w, SCREEN_SIZES[size ?? 'computer'], url && '')
      return inTurn(e, async (s) => {
        free(e)
        hand(e, {})
        if (size) s.act({ do: 'size', ...SCREEN_SIZES[size] })
        if (url) await s.open(url)
        else if (go) s.act({ do: 'go', to: go })
        return s.settled()
      })
    },
    act({ workspace, ...a }: At<'screen.act'>): Promise<ScreenPage> {
      const e = there(workspace)
      return inTurn(e, async (s) => {
        free(e)
        await s.hand(a, (at) => (free(e), hand(e, at ? { at } : {})))
        return s.settled()
      })
    },
    async clear({ project }: Params<'screen.clear'>) {
      await o.port.clear(project)
      return {}
    },
    // Nobody looks for a while, or the workspace is archived or gone: the screen closes.
    tick() {
      for (const id of urls.keys()) if (!o.live(id)) urls.delete(id)
      for (const [id, e] of open)
        if (!o.live(id) || (!e.views && Date.now() - e.idleAt > limits.screenIdleMs))
          e.screen.then(
            (s) => s.close(),
            () => {},
          )
      o.port.sweep()
    },
    stop: () => o.port.stop(),
  }
}

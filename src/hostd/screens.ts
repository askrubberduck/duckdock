// The screens of this host's workspaces, one each, and their viewers (screen.attach). What a screen is (a page in
// Chrome, screen-web.ts) is behind ScreenPort. Here: who looks at it, how much of it is on the way to each, and when it
// closes.
import { lineBuffer } from '../lines.ts'
import { screenInput } from '../params-screen-schema.ts'
import {
  type Params,
  type ProjectId,
  SCREEN_FRAME,
  type ScreenFrameKind,
  type ScreenInput,
  screenFrame,
  type Workspace,
  type WorkspaceId,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { limits } from './limits.ts'
import type { End } from './splice.ts'

export type ScreenSize = Pick<Params<'screen.attach'>, 'width' | 'height' | 'touch'>
export type ScreenAct = Exclude<ScreenInput, { do: 'ack' | 'again' | 'scroll' }>
export interface View {
  pump(): void // there is room again
  again(): void // the next frame is a key frame, sent now
  scroll(to: { y: number; n: number; end: boolean }): void // this viewer's own: it takes no picture till its end
  end(): void
}
export interface Screen {
  // room: whether out may be called with a picture now. A state waits for it too.
  view(
    takes: Pick<Params<'screen.attach'>, 'codecs' | 'ahead'>,
    room: () => boolean,
    out: (kind: ScreenFrameKind, data: Uint8Array) => void,
  ): View
  act(a: ScreenAct): void
  url(): string // '': nothing opened yet
  close(): void
  closed: Promise<void> // by close, by itself, or with its browser
}
export interface ScreenPort {
  open(project: ProjectId, size: ScreenSize, url: string): Promise<Screen>
  sweep(): void // drops what a removed project left
  stop(): void
}

// On the way to a viewer, unacked: past it, a new picture waits, and only the newest one goes then. Bytes, as a slow
// network's queue is what makes a click late; two frames always, else a far viewer gets one a round trip.
const WAY_BYTES = 48 << 10,
  WAY_FRAMES = 30
const LINE = 256 << 10 // a viewer's longest line

export function createScreens(o: {
  port: ScreenPort
  workspace(id: WorkspaceId): Workspace // throws unless it can take a screen now (a branch switch: not now)
  live(id: WorkspaceId): boolean // there, and not archived
}) {
  type Entry = { screen: Promise<Screen>; views: number; idleAt: number }
  const open = new Map<WorkspaceId, Entry>(),
    urls = new Map<WorkspaceId, string>() // where a closed screen was: the next one opens there
  const entry = (w: Workspace, size: ScreenSize): Entry => {
    const was = open.get(w.id)
    if (was) return was
    const e: Entry = { screen: o.port.open(w.projectId, size, urls.get(w.id) ?? ''), views: 0, idleAt: Date.now() }
    open.set(w.id, e)
    const forget = () => void (open.get(w.id) === e && open.delete(w.id))
    e.screen.then((s) => s.closed.then(() => (urls.set(w.id, s.url()), forget())), forget)
    return e
  }

  async function run(e: Entry, screen: Screen, takes: Parameters<Screen['view']>[0], end: End) {
    let seq = 0,
      videos = 0,
      bytes = 0
    const way: { seq: number; size: number }[] = [],
      room = () => way.length < 2 || (way.length < WAY_FRAMES && bytes < WAY_BYTES)
    let view: View | undefined
    try {
      await new Promise((r) => setImmediate(r)) // the call's answer goes first
      view = screen.view(takes, room, (kind, data) => {
        way.push({ seq: ++seq, size: data.length })
        bytes += data.length
        const video = kind === SCREEN_FRAME.key || kind === SCREEN_FRAME.delta ? ++videos : 0
        void end.write(screenFrame({ kind, seq, video, data })) // room bounds what waits
      })
      void screen.closed.then(async () => (await end.end(), end.kill()))
      const lines = lineBuffer(LINE),
        dec = new TextDecoder()
      for await (const b of end.read)
        for (const l of lines.push(dec.decode(b, { stream: true }))) {
          const x = parse(screenInput, JSON.parse(l), '')
          if (x.do === 'ack') {
            while (way.length && way[0]!.seq <= x.seq) bytes -= way.shift()!.size
            view.pump()
          } else if (x.do === 'again') {
            // what was on the way is lost: no ack of it comes
            bytes = way.length = 0
            view.again()
          } else if (x.do === 'scroll') view.scroll(x)
          else screen.act(x)
        }
    } catch {
      // a line that is no input: this viewer is cut, never quoted (it may hold what the human typed)
    } finally {
      view?.end()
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
        if (first) screen.act({ do: 'size', ...size })
        return (end: End) => void run(e, screen, { codecs, ahead }, end)
      } catch (err) {
        e.views--
        throw err
      }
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

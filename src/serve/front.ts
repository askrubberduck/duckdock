// The ways a phone reaches the remote panel (serve --remote), several at once, each behind one port: who a request comes
// from, the page's address, why it serves no phone, and what moves with the panel. The panel listens for each on a port of
// its own, so a request's way is the door it came in by, never what it says; a device pairs by one way and gets in by it alone.
// The panel, its devices and its service know no way by name.
import { readRemote, WAYS, type WayId } from '../client/prefs.ts'
import type { Lifetime } from '../lifetime.ts'
import type { RemoteCause, RemoteDoubt, RemoteStatus } from '../serve-schema.ts'
import { proxy } from './front-proxy.ts'
import { rtc } from './front-rtc.ts'
import { tailscale } from './front-tailscale.ts'

// A reason in both forms, built in one place from one condition.
export type Why = { why: string; cause: RemoteCause }

export interface Front {
  id: WayId
  // The port the panel listens on for it, when a proxy outside this process is told it; else any.
  port?(): number
  // Told that another program has that port: the panel serves its other ways and tries again. Without it, the panel ends.
  taken?(): void
  // origin: the one page origin let in; login: the one that may pair. Either is absent until known.
  // node: the machine's name, for the pairing screen. panel: what GET /pair says it is, for the way's own check.
  address(): { origin?: string; login?: string; node?: string; panel?: string }
  // What a QR carries: the page with a pairing code. None: not known yet.
  link(code: string): string | undefined
  // Who the request comes from; none: refused. "": a way without logins, the same in address().
  login(req: Request): string | undefined
  // Of a running panel on this port: why it serves no phone (none: it serves), its sign-in link while it waits for one;
  // doubt: it serves, but this machine could not make sure that a phone gets here.
  status(port: number): Partial<Why> & Pick<RemoteStatus, 'login'> & { doubt?: RemoteDoubt }
  // serve --remote's: started, and kept in front of the port until stop.
  keep(port: number, life: Lifetime): { stop(): Promise<void> }
  // What a panel that died left running, stopped.
  end(): Promise<void>
  // Its keys (base64; "": none): they move with the panel, so its address stays. dir: the prefs' by default.
  keys: { export(): string; import(b64: string, dir?: string): void; forget(): void }
  // What a move needs. blocked: why no machine could serve now; lacks: what this one lacks; probe: a host's shell
  // command that fails when what it needs can't be reached from there, and why.
  moves: {
    blocked(): string | undefined
    lacks(): string | undefined
    probe?: { cmd: string; why(out: string): string }
  }
}

const FRONTS: Record<WayId, Front> = { tailscale, rtc, proxy }
// Every way, on or not: its keys and its devices are kept while it is off.
export const allFronts = () => WAYS.map((w) => FRONTS[w])
// Those on, by the prefs' remoteWays, read each time: the panel, its CLI and the clients are separate processes.
export const fronts = (ways = readRemote().ways) => ways.map((w) => FRONTS[w])

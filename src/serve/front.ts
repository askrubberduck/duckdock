// How a phone reaches the remote panel (serve --remote), behind one port: who a request comes from, the page's address,
// why it serves no phone, and what moves with the panel. The panel, its devices and its service know no way by name.
import { readRemote } from '../client/prefs.ts'
import type { Lifetime } from '../lifetime.ts'
import type { RemoteCause, RemoteStatus } from '../serve-schema.ts'
import { rtc } from './front-rtc.ts'
import { tailscale } from './front-tailscale.ts'

// A reason in both forms, built in one place from one condition.
export type Why = { why: string; cause: RemoteCause }

export interface Front {
  // origin: the one page origin let in; login: the one that may pair. Either is absent until known.
  address(): { origin?: string; login?: string }
  // Who the request comes from; none: refused. "": a way without logins, the same in address().
  login(req: Request): string | undefined
  // Of a running panel on this port: why it serves no phone (none: it serves), its sign-in link while it waits for one.
  status(port: number): Partial<Why> & Pick<RemoteStatus, 'login'>
  // serve --remote's: started, and kept in front of the port until stop.
  keep(port: number, life: Lifetime): { stop(): Promise<void> }
  // What a panel that died left running, stopped.
  end(): Promise<void>
  // Its keys (base64; "": none): they move with the panel, so its address stays. dir: the prefs' by default.
  keys: { export(): string; import(b64: string, dir?: string): void; forget(): void }
  // What a move needs. blocked: why no machine could serve now; lacks: what this one lacks; probe: a host's shell
  // command that fails when it can't be reached from there, and why.
  moves: {
    blocked(): string | undefined
    lacks(): string | undefined
    probe: { cmd: string; why(out: string): string }
  }
}

// The prefs' remoteWay, read each time: the panel, its CLI and the clients are separate processes.
export const front = (): Front => (readRemote().way === 'rtc' ? rtc : tailscale)

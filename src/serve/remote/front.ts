// The ways a phone reaches the remote panel (serve --remote), several at once, each behind one port: the page's
// address, why it serves no phone, and what moves with the panel. The panel listens for each on a port of
// its own, so a request's way is the door it came in by, never what it says; a device pairs by one way and gets in by it alone.
// The panel, its devices and its service know no way by name.
import { readRemote } from '../../client/prefs.ts'
import { WAYS, type WayId } from '../../lib/client-choices.ts'
import type { Lifetime } from '../../lib/lifetime.ts'
import type { RelayTrouble, RemoteDoubt } from '../../schema/serve.ts'
import { proxy } from './front-proxy.ts'
import { rtc } from './front-rtc.ts'
import type { Why } from './way-state.ts'

export interface Front {
  id: WayId
  // The port the panel listens on for it, when a proxy outside this process is told it; else any.
  port?(): number
  // Told that another program has that port: the panel serves its other ways and tries again. Without it, the panel ends.
  taken?(): void
  // origin: the one page origin let in; absent: not set yet, and nobody gets in. node: the machine's name, for the
  // pairing screen. panel: what GET /pair says it is, for the way's own check.
  address(): { origin?: string; node?: string; panel?: string }
  // What a QR carries: the page with a pairing code. None: not known yet.
  link(code: string): string | undefined
  // Of a running panel: why it serves no phone (none: it serves). doubt: it serves, but this machine could not make
  // sure that a phone gets here. relay: it serves, but not phones in other networks.
  status(): Partial<Why> & { doubt?: RemoteDoubt; relay?: RelayTrouble }
  // serve --remote's: started, and kept in front of the port until stop.
  keep(port: number, life: Lifetime): { stop(): Promise<void> }
  // Its keys (base64; "": none): they move with the panel, so the paired devices know it. dir: the prefs' by default.
  keys: { export(): string; import(b64: string, dir?: string): void; forget(): void }
}

const FRONTS: Record<WayId, Front> = { rtc, proxy }
// Every way, on or not: its keys and its devices are kept while it is off.
export const allFronts = () => WAYS.map((w) => FRONTS[w])
// Those on, by the prefs (readRemote's ways), read each time: the panel, its CLI and the clients are separate processes.
export const fronts = () => readRemote().ways.map((w) => FRONTS[w])

import type { Method, Params, Result, Session, SessionEvent } from "../protocol.ts";

export interface HostState {
  name: string;
  connected: boolean;
  sessions: Session[]; // last known rows; kept (read-only) while disconnected
}

export type ClientUpdate =
  | { type: "hosts" } // connection state or a session row changed; re-read hosts()
  | { type: "event"; host: string; event: SessionEvent };

// What the TUI consumes. Implemented by mock.ts now and conn.ts (P3).
export interface Client {
  hosts(): HostState[];
  on(fn: (u: ClientUpdate) => void): () => void;
  // "session.events" also subscribes the caller to that session's live events (see protocol.ts).
  call<M extends Method>(host: string, method: M, params: Params<M>): Promise<Result<M>>;
  // Runs argv on the host with the terminal attached (real client: ssh -t). Caller suspends the UI.
  interactive(host: string, argv: string[]): Promise<void>;
}

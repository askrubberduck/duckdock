// JSON-RPC methods of commands on another host (protocol/lend.ts): name -> result (rpc.ts Methods). After join and use
// the connection is no RPC: it carries many streams (hostd/mux.ts). The one of the two hosts that reaches the other
// calls.
import type { SandboxEngineState } from './sandbox.ts'

export interface LendMethods {
  // To the source, from an executor that calls it: this connection is the way there. A newer one closes the older.
  'lend.join': {}
  // To the executor, from a source that calls it. to: the machine the source means, as an alias may lead elsewhere.
  // Refused until the human there lets machine in (HostSettings.lend).
  'lend.use': {}
  // To the source, from the human's client: whether the executor answers and can run commands. Kind disconnected: there
  // is no way there now.
  'lend.check': SandboxEngineState
}

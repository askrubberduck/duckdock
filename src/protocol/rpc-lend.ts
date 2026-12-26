// JSON-RPC methods of commands on another host (protocol/lend.ts): name -> result (rpc.ts Methods). After join and use
// the connection is no RPC: it carries many streams (hostd/mux.ts). The one of the two hosts that reaches the other
// calls.
import type { LendRow, RemoteRun } from './lend.ts'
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
  // To the executor, from its human's client: the environments that it keeps for others. stop: the command in it ends,
  // its files stay; drop: they go.
  'lend.list': LendRow[]
  'lend.stop': {}
  'lend.drop': {}
  // To the source, the MCP server's remote_run: a command in the environment of the caller's workspace on the host that
  // the human chose for the project (ProjectSettings.borrow). state, code, output, held: as sandbox.run's. A host that
  // does not answer: kind disconnected, at once; one that goes away while the command runs: the same, and no file came.
  'remote.run': RemoteRun | { state: 'preparing' | 'waiting' | 'stopped'; code: null; output: '' }
}

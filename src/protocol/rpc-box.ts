// JSON-RPC methods of the commands' containers (protocol/box.ts): name -> result (rpc.ts Methods). After join and use the
// connection is no RPC: it carries many streams (hostd/mux.ts). The one of the two hosts that reaches the other calls.
import type { BoxEngineState, BoxList, BoxRun } from './box.ts'

export interface BoxMethods {
  // To the chat's host, from one that runs its commands and calls it: this connection is the way there. A newer one
  // closes the older.
  'box.join': {}
  // To the host that runs commands, from the chat's host. to: the machine it means, as an alias may lead elsewhere.
  // Refused until the human lets machine in (box.grant).
  'box.use': {}
  // From the human's client alone, to the host that is to run commands: it takes those of another one's chats from here
  // on. fresh: it did not before. That host gives it up once no chat there runs commands here. revoke: the human does.
  'box.grant': { fresh: boolean }
  'box.revoke': {}
  // From the human's client, to the chat's host: whether the other one answers and what it can run. Kind disconnected:
  // there is no way there now.
  'box.check': BoxEngineState
  'box.list': BoxList
  // stop: the command in a container ends, its files stay. drop: they go; refused while a command runs there.
  'box.stop': {}
  'box.drop': {}
  // The MCP server's box_run: a command in the container of the caller's workspace, where the human chose for the chat
  // (Session.box). A host that does not answer: kind disconnected, at once; one that goes away meanwhile: the same.
  'box.run': BoxRun
}

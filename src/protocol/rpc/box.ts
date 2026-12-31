// JSON-RPC methods of the commands' containers (protocol/box.ts): name -> result (rpc/rpc.ts Methods). After join and use the
// connection is no RPC: it carries many streams (hostd/box/mux.ts). The one of the two hosts that reaches the other calls.
import type { MachineId } from '../../schema/settings.ts'
import type { BoxEngineState, BoxList, BoxRun } from '../box.ts'
import type { PoolPlan } from '../pool.ts'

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
  // The pool: the hosts that take each other's commands, all of them that the human has in duckdock. From the human's
  // client, and from the hub for its members: set is the whole list as by sees it, in place of the one that by gave
  // before; one with no other host in it is a pool too. away: names that by could not ask for their machine now, which stay as they were. on: a client gave a list
  // here, so the pool is on.
  'box.pool': { machine: MachineId; on: boolean }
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
  // The MCP server's git_run, in a chat whose commands run in a sandbox: one git, gh or glab command on the chat's host.
  // code: null: its time was up.
  'git.run': { code: number | null; output: string }
  // The wrapper of a heavy program in a chat of the pool (hostd/sessions/heavy.ts), before it runs. No id: not heavy, it runs as
  // ever. there: it ran on another host; out, err: files on this host with what it wrote, the wrapper's to delete. Kind
  // unknown: it began there and its end is not known, so it never runs again by itself. end: it ran here.
  'heavy.start': { id?: string; there?: { head: string; code: number; out: string; err?: string } }
  'heavy.end': {}
  // From the human's client: where command would run now, from the folder cwd of a project here, without a run.
  'pool.explain': PoolPlan
}

import type { Helper } from './helper.ts'

// JSON-RPC methods of the helpers: name -> result (rpc.ts Methods). All are the human's, never an agent's. A helper's
// memory: notes.*, with the owner kind helper.
export interface HelperMethods {
  'helper.list': { helpers: Helper[] } // by name
  // A new one, or the one of its id changed whole. kind absent: a project that this host does not have.
  'helper.put': { helper: Helper }
  'helper.remove': {} // its notes stay as long as a forgotten one does
}

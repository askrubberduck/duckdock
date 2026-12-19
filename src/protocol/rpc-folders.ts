// JSON-RPC methods of a synced folder's stream (hostd/folder-link.ts): name -> result (rpc.ts Methods).
// The center of the sync (the hub, else the Mac) gets a raw stream to the sync program of one folder on another
// machine. A call names the group and the folder, never a program, a command or a path: the machine chooses these
// itself. The center calls a machine that it reaches (pipe). A machine that it does not reach, a Mac under a hub, joins
// the hub, and dials a stream of its own when it is asked (folders.open).
import type { AllowedFolder } from './folders.ts'

export interface FolderMethods {
  // After its answer this connection is the program's stdin and stdout, byte for byte, and no RPC. The program ends with
  // the connection, and the connection with the program: the center closing its side ends both, no reply comes after. machine: the one the center means; any other refuses, as an
  // alias may lead elsewhere.
  'folders.pipe': {}
  // To a hub: this connection is that machine's, for its folders.open. A newer join of the machine closes the older one.
  // It gets no broadcasts.
  'folders.join': {}
  // To a hub: n, a folders.open's, makes this connection that stream, as folders.pipe's. n works once, for the machine
  // it was sent to, for a short time. error: the machine opens none, and why; the connection stays RPC.
  'folders.dial': {}
  // The human's client names the hub that this machine joins, by this machine's own ssh alias for it; null: none. Kept
  // over a restart. Refused on a hub and on a hub's member; gone once this machine becomes either.
  'folders.hub': {}
  // Opens a folder on this machine at path, or closes it (null); its running program ends. A folder that is not there is
  // made, but never again while it is open. From the human's client; on a hub's member, from its hub alone.
  'folders.allow': {}
  // The folders open on this machine. error: why one cannot sync now. One that is not in the list waits for the human.
  'folders.allowed': { folders: (AllowedFolder & { error?: string })[] }
}

import type { GroupId } from '../../schema/settings.ts'
// JSON-RPC methods of a synced folder's stream (hostd/folders/link.ts): name -> result (rpc/rpc.ts Methods).
// The center of the sync (the hub, else the Mac) gets a raw stream to the sync program of one folder on another
// machine. A call names the group and the folder, never a program, a command or a path: the machine chooses these
// itself. The center calls a machine that it reaches (pipe). A machine that it does not reach, a Mac under a hub, joins
// the hub, and dials a stream of its own when it is asked (folders.open).
import type { FolderSync, MachineId, OpenFolder } from '../folders.ts'

export interface FolderMethods {
  // After its answer this connection is the program's stdin and stdout, byte for byte, and no RPC. The program ends with
  // the connection, and the connection with the program: the center closing its side ends both, no reply comes after. machine: the one the center means; any other refuses, as an
  // alias may lead elsewhere. opening: the one the center's history is of; another refuses, kind stale.
  'folders.pipe': {}
  // To a hub: this connection is that machine's, for its folders.open. A newer join of the machine closes the older one.
  // It gets no broadcasts. name: what the machine calls itself. folders: the ones open there, sent again on this
  // connection as they change; never a path of theirs.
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
  // This machine, its group (HostSettings.group) and the folders open on it. error: why one cannot sync now.
  // installing: it can once Mutagen is installed here, which goes on now.
  'folders.allowed': { machine: MachineId; group?: GroupId; folders: OpenFolder[] }
  // This machine's version of a file in conflict (ConflictFile), from the human's client: sha names the version that was
  // shown, and another one refuses, kind stale. file: its size, its time, and its text, redacted, unless it is large or
  // binary.
  'folders.file': { size: number; at: number; text?: string }
  // Moves that version out of the folder, so that the sync brings the other one. path: where it is kept here. duckdock
  // never deletes it.
  'folders.aside': { path: string }
  // To the center, from the human's client: the hosts that take part, by the center's own aliases; off: turned off in
  // duckdock, so its sync waits. A hub has its members instead, and reads only who is off.
  'folders.hosts': {}
  // The center's sync, a row for each machine of each folder. engine.error: why it does not run; installing: it
  // installs now. A read starts nothing.
  'folders.status': { engine: { version: string; error?: string; installing?: true }; rows: FolderSync[] }
}

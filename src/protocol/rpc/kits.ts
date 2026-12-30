// JSON-RPC methods of the kits domain: name -> result (rpc/rpc.ts Methods).
import type { BlobInfo } from '../../schema/params/params.ts'
import type { GroupId } from '../../schema/settings.ts'
import type { HostGroups } from '../groups.ts'
import type { LibraryState } from '../hub.ts'
import type { HostKit, KitReview, KitShow, LibraryKit, Marketplace, VaultEntry, VaultHostState } from '../kits.ts'

export interface KitMethods {
  // The kit library (hostd/kits/library.ts), on the kits' source: local, or the hub. list: its folder's kits and
  // kits.json's groups; get: a kit's .ddkit as a blob; put: a .ddkit written as a blob, into the folder (a kit of that
  // name replaced, its groups kept; groups: set them too); assign: its groups ([] none), kept taken off; remove: its
  // file and groups.
  // Each change sends kits {library: true}. Nothing here approves anything.
  // pending: the library moves here from that host (a hub's move, client/kits/sync.ts moveLibrary): till its copy
  // lands, kit-sync drops nothing anywhere.
  'kit.list': { dir: string; kits: LibraryKit[] } & LibraryState
  // get: the ready version (current: the folder's, to edit it; export: the folder's to give away, refused when
  // something in it looks like a key). review: what the folder's version may run, against
  // the ready one; to.exec: what approve takes, the whole version for one an agent made. approve: the folder's version's
  // exec, for every host of the kit (stale when it changed since).
  'kit.get': BlobInfo
  'kit.review': KitReview
  'kit.approve': LibraryKit
  // put's from: pack (a pack, a capture: what looks like a key refuses it) or import (it warns: someone else's kit); as:
  // the kit under that name; dry: nothing written, the blob kept for the put that follows (what it would replace).
  'kit.put': LibraryKit & { warnings?: string[]; replaces?: LibraryKit }
  // capture: a kit from this host's agent dir (kit.capturable lists its skills, agents and commands), as a blob for
  // the source's kit.put; nothing is approved, and a key in it refuses it.
  'kit.capturable': { dir: string; skills: string[]; agents: string[]; commands: string[]; mcp: string[] }
  'kit.capture': BlobInfo
  // The kit editor's marketplaces on this host, for an agent (antigravity and opencode: Claude's): the connected ones,
  // then those of KNOWN_MARKETS (src/kits/marketplaces.ts) and added not, unread. marketplace: one read from its source
  // (a shallow clone into hostd's cache; connected: read from the agent's own copy). capture's market takes a
  // marketplace's skills as files from the same place. marketplace with a source and no name: one the human adds, by
  // the name its marketplace.json gives (the name its CLI registers).
  'kit.marketplaces': { marketplaces: Marketplace[] }
  'kit.marketplace': Marketplace
  'kit.show': KitShow
  'kit.file': { data: string }
  // edit: one new version, all its merges (each capture's token) in it.
  'kit.edit': LibraryKit
  // The MCP server's kit tools (hostd/kits/agent.ts), token as session.peers': refused to a line's or a reviewer's chat,
  // and off the library's host. They never approve, assign or remove. agent_save: a new kit from a folder of the
  // caller's workspace, or (base) a version over the one read; it waits for kit.approve, whatever it runs.
  // groups: each group's name, by id
  'kit.agent_list': {
    dir: string
    kits: LibraryKit[]
    pending?: string
    items: string[]
    groups: Record<GroupId, string>
  }
  'kit.agent_read': { kit: KitShow } | { version: string; text: string }
  'kit.agent_save': LibraryKit
  'kit.assign': {}
  'kit.remove': {}
  // Host groups on the kits' source (protocol/groups.ts), groups.json; made with its main on the first read. put: no id
  // makes a group (its id returned), else changes the one named, its env and MCP servers by name (null: out); delete:
  // refused for main (kind refused), its kits' and entries' assignment to it gone. Each change sends kits {library: true}.
  'group.list': HostGroups
  'group.put': { id: GroupId }
  'group.delete': {}
  // A hub's move (client/hub.ts moveHub, client/kits/sync.ts moveLibrary), so that the vault is always whole in one place. The
  // rules: hostd/kits/library-marks.ts. pending: this library waits for from's copy of that move (null: the human's fresh start,
  // its kits and vault erased; refused on a frozen one, and kind stale when its marks are not the ones seen). Ops: freeze, on the old source: it moves to from (refused if from's format does not take what it holds); unfreeze: it
  // serves again; cancel: it waits no more, yet stays no source; lift: its wait undone. state: its id and marks. export:
  // the whole library of a frozen one as a blob (its kits, their ready versions, kits.json, the vault). import: into
  // the one that waits for that very move; done already: nothing. Kind choose, pending and import: kits, secrets or folders are
  // kept here, no copy lands over them. wipe: a frozen one's vault erased once its copy landed, its mark kept.
  // wiped: that library's wipe is done (the new source's wipe list).
  'kit.pending': {}
  'library.state': LibraryState
  'library.export': BlobInfo
  'library.import': {}
  'library.wipe': {}
  'library.wiped': {}
  // A host's kits (hostd/kits/kits.ts), one call at a time. apply: the kit in a blob, checked against version and exec, put in
  // place: a file of the kit's is written, one that left it removed if unchanged; a file not the kit's, edited, or
  // another kit's is left as it is (a conflict). A retry of the same version does nothing new. drop: its files
  // removed as apply would, its instructions gone. resolve: a conflict's path, take (the kit's file) or keep (the disk's),
  // refused (stale) unless disk and kit are the sha256s the human saw ('' for none). A hub's member takes apply and drop
  // only from its hub's connection (kind hub).
  'kit.apply': HostKit
  'kit.drop': {}
  'kit.status': { kits: HostKit[]; group?: GroupId } // group: HostSettings.group, none when unset
  'kit.resolve': HostKit
  // rerun: its tools checked and the missing ones installed again; script: its install.sh run again too. log: the
  // tools' and install.sh's last output here, redacted, its last KIT_LOG bytes; tail: at most that many of
  // its last characters (logTail).
  'kit.rerun': HostKit
  // answer: text and a newline to the kit's run that asks (a tool's, by kind:name, else its install.sh); refused
  // (stale) when nothing of the kit asks now, or it asks a question other than the one at names (KitAsk.at).
  'kit.answer': {}
  // The vault on the kits' source (hostd/settings/vault.ts): secrets and files, each for the groups it names, never archived
  // (a hub's move carries it, with the library).
  // list: no value in it; set: a new entry, or one's value, data or groups, no secret by a reservedSecret name; get: one's
  // value or data (base64), for its route only (kit-sync): the one call that returns a secret's value. take: a file put
  // on a hub's member over the host's own, while that is the sha256 seen there (the human's Replace).
  'vault.list': { entries: VaultEntry[] }
  'vault.set': VaultEntry
  'vault.delete': {}
  'vault.get': { value: string }
  // A host's side. put: a file under $HOME (not in duckdock's own home), 0600 or 0644, at most VAULT_FILE bytes; one
  // there that is not the vault's is refused unless over is its sha256 (the human's Replace). drop: the vault's file, if it is still the sha256 it put.
  // secrets: the host's shared layer, whole, in one write: a name not there goes, null leaves it as it is (the source
  // has the entry but lost its value). The host's own value of a name acts over it.
  // state: what the host has of these secrets (the shared layer's) and files (sha256s; kept: the human chose the
  // host's own), and every one the vault put here (owned). keep: the host's own file stays, while it is the sha256 seen.
  'vault.secrets': {}
  'vault.take': {}
  'vault.put': {}
  'vault.drop': {}
  'vault.state': VaultHostState
  'vault.keep': {}
  'kit.log': { text: string }
}

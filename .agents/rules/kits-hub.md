---
paths:
  - "src/protocol/kits.ts"
  - "src/protocol/groups.ts"
  - "src/protocol/hub*.ts"
  - "src/protocol/folders.ts"
  - "src/protocol/tracker.ts"
  - "src/protocol/rpc/kits.ts"
  - "src/protocol/rpc/hub.ts"
  - "src/schema/params/kits.ts"
  - "src/schema/params/hub.ts"
  - "src/hostd/server/kits.ts"
  - "src/hostd/server/hub.ts"
  - "src/hostd/server/folders.ts"
  - "src/kits/**"
  - "src/schema/kit.ts"
  - "src/hostd/kits/**"
  - "src/hostd/settings/vault.ts"
  - "src/hostd/settings/secrets.ts"
  - "src/hostd/hub/**"
  - "src/hostd/folders/**"
  - "src/hostd/splice.ts"
  - "src/schema/mutagen.ts"
  - "src/schema/params/folders.ts"
  - "src/protocol/rpc/folders.ts"
  - "src/client/hub*.ts"
  - "src/client/domains/hub.ts"
  - "src/client/kits/**"
  - "src/client/settings/vault.ts"
  - "src/client/settings/env-list.ts"
  - "src/client/folders.ts"
  - "src/app/settings/folders.tsx"
---
# Hub and kits

The hub is the hostd that connects to the other hosts. A member is a host that joined it.

## Hub

- A hub move is a new epoch (`moveHub`, `src/client/hub.ts`). A member takes the hub's calls (`hub.answer`,
  `board.relay`, `factory.release`, `factory.enqueue` with `hub`) only in its epoch, and only on the connection that
  sent the join it took. It refuses any other with kind `hub`.
- A member puts a tracker key only with the hub's claim (`hub.ask`), from each path. So does the hub's own line: the
  hub places tickets on it as on a member, and it asks in process (`ask`, `src/hostd/hub/hub.ts`). The hub decides an
  origin's claims only when the origin is active in its epoch. `claimFor` (`src/protocol/hub-policy.ts`) is the grant
  rule for hostd and the mock.
- Kits, the vault and the host groups live on the kits' source: `kitSource` (`src/client/kits/look.ts`), the hub if
  there is one, else `local`.
- Each host has one sender. The hub's hostd sends to itself and its members. The Mac sends to the hosts outside the
  hub, and the shared settings to the hub too. A member takes kits, vault files, shared secrets, shared settings and
  open folders only from its hub (`fromHub`, `src/hostd/server/server.ts`). Add a new method of that sort there. The human's
  Replace of a member's file goes through its hub (`vault.take`).
- Each path that removes a host uses `removeHost` (`src/client/hub.ts`). It refuses a hub that answers and has
  members.
- `hub.drop` frees the removed host's tickets at once. The last member stays in the hub's config but is let go:
  without a member the hub's library loses its source.
- hostd edits `authorized_keys` only from the default `~/.duckdock`: tests run with the real HOME.

## Secrets

- An agent key that the human saves for all hosts goes to the host's group.
- A host's own secrets (`secrets.json`) go over the shared ones (`secrets-shared.json`). Only `vault.secrets` writes
  the shared file, whole. Redaction and a key scan take both values of one name (`layers`). A file that does not read
  fails closed.
- kit-sync sends the shared secrets only with each value read. `null` keeps the host's value when the vault lost its
  own.
- Only a removal of a host from duckdock erases its shared secrets (`forgetHost`): never a disconnect, a disable, a
  rename or a leave. It never erases a vault.
- No shared secret has a `reservedSecret` name (`src/protocol/tracker.ts`). kit-sync leaves such a name out, so that
  the others still go.
- A host deletes its copy of a shared secret only while its hub does not answer (`member.down`).
- A phone never deletes from the vault (`REMOTE_DENIED`).
- The vault and its files do not go into the archive (`hidden`).

## Host groups

- Kits and vault entries go to host groups (`src/protocol/groups.ts`, the human, 2026-12-05), never to hosts. Read a
  host's group with `groupOf`. A host with no group, or with a deleted one, is in `main`. `main` is never deleted.
- A new secret goes to `main`. A secret for one host is that host's own. A secret for one repository goes to its
  variables.
- An entry on no group is held: no host gets it till the human sends it. A save of an existing entry keeps its groups.
- A group's env and MCP servers reach a host only through kit-sync (`settings.group`), never through `settings.dock`.
  `group.put` patches them by name, so that two writers keep each other's keys.

## Kits

- On a host, only `src/hostd/kits/kits.ts` writes a kit's file, one owner for each path. When a kit goes, release a file
  that the kit found and never wrote. Never remove it.
- Only `kit.approve` approves what a version can run (`execOf`), never a pack, a capture, an import or an edit.
- A version that an agent made (`kit.agent_save`) waits for `kit.approve` of that very version, even if it runs
  nothing. So does each version made from it (`held`).
- A kit's tools are data in kit.toml. Never generate an install.sh: that file is the human's own.
- hostd uninstalls a plugin only if a kit's run installed it (`kit_plugins`) and no kit on the host names it.
- `kit.edit` is refused when the kit has a newer version than the one that the editor showed.

## Automations

- Automations live in the library (`automations.json`). kit-sync sends each host its whole list (`automation.sync`), and
  a host keeps no other. Never change one on a host.
- `automationOn` (`src/protocol/automation.ts`) says which hosts an automation names.
- An agent only drafts (`automation.agent_draft`). A draft becomes an automation only by the human's `automation.put` of
  the whole of it. Never give an agent a method that turns one on, runs one or changes a live one.

## A move of the library

- A library marked `pending` places, drops and takes nothing until its copy lands.
- The library moves only through `moveLibrary` (`src/client/kits/sync.ts`): freeze the old source, copy, then wipe it.
  hostd exports only a frozen library. It imports only into an empty or wiped one that waits for that very move. Never
  wipe one that is not frozen for that move. Only Start again and the wipe after a landed copy erase.
- If both sides hold kits, secrets, group folders or automations, refuse with kind `choose`.
- Name a library by its id (`src/hostd/kits/library-marks.ts`): `local` is another computer for each client. Never freeze,
  copy or wipe by the alias alone.
- New content in the library's files raises `LIBRARY_FORMAT`, never adds a flag. A library without that content still
  moves to the previous release (`readsLibrary`, `src/protocol/hub.ts`).

## Folder sync

The center is the hostd that syncs the folders: the hub, or the Mac without a hub. An opening is one machine's consent
to sync one folder (`AllowedFolder`). A pair is one folder on the center and on one other machine.

- A group's folders name a machine by `MachineId`, never by a host's name.
- `folderPathOk` (`src/protocol/folders.ts`) is closed: it refuses each path that it does not know. Never add the name
  of one program's folder to it. Compare names only through `fold`.
- The center can be hostile. A machine takes from it only the group, the folder and the opening. Never take a path, a
  command or a program from the center. Only the human's client sets the hub that a machine joins (`folders.hub`).
- Check the real path at each allow and each start. Make a missing folder only when a folder is opened: an empty
  folder in place of a vanished one looks like a deletion.
- On macOS an agent never runs without its sandbox. A Linux machine that joined a hub by itself syncs nothing, because
  it has no sandbox.
- An opening's id names one real directory. A folder that is closed and opened again gets a new id. So does one opened
  at another path, and one whose link leads to another place. A new id is a new pair without a history. Never move an
  id to another directory: with the old history the engine deletes on the other machines each file that the new
  directory lacks.
- Ask what is at a synced folder's path only through `src/hostd/folders/place.ts`. Never call a synchronous file
  function on such a path in a timer, a status, a list or a pass: a dead disk holds all of hostd. A start and an allow
  `ask` for their own path last, then call `now` with no await between.
- Another directory in a synced folder's place waits for the human.
- While a move of the library can still be undone (`held`), no stream runs and no pair ends.
- An inode alone does not name a directory: two new disks give the same one (`Place.dir`).
- A folder seen away (a disk unplugged) gets a new id at once (`renewed`): the disk can lack its last writes, and the
  old history deletes those files elsewhere. A disk that does not answer keeps its id.
- hostd does not catch a disk that was away unseen and came back with the same device number. This gap is accepted.
- Store a new id in the step that gets the answer (`seen`), before anything trusts the answer.
- Mutagen sees a vanished root late or never. So hostd checks each open folder itself and ends the stream.
- Only the pass of `src/hostd/folders/sync.ts` ends a pair, and only if the groups and the openings do not want it.
  What the pass could not read stays as last known and ends no pair.
- An await makes what a pass read before it old. Take the gate, the ends and the plan from one view with no await in
  it. After a later await, read the gate or the library again.
- Only a pair that the last pass approved gets a stream. A push only narrows the gate. Only a pass widens it.
- `folders.join` refuses the id of a machine that the center knows as a host.
- A pair that halted because one side lost its folder or all its files stays stopped for good, over a restart too
  (`halted`). Never resume it: one stray file in the emptied folder makes Mutagen delete the rest elsewhere. Only a
  new opening syncs that folder again. Forget a halt only when its pair is neither wanted nor in the engine.
- A lost copy of the center's own (`folder-copies`) is an error, never a new empty copy.
- The folders move with the library, without a history (the human, 2026-12-19). `centerIs`
  (`src/hostd/kits/library-marks.ts`) is the one state of it for hostd and the mock. Never add a second one. A center that
  is `over` closes no opening: the next center takes it as it is.
- `moveHub` refuses with kind `behind` while a machine is behind, till the human confirms.
- `folderRoles` (`src/client/kits/sync.ts`) alone tells the center its hosts and this computer its hub. An opening on
  the human's computer starts only from an act of its human.
- `mutagen.ts` knows no group, hub or machine, and `hostd/folders/sync.ts` knows no Mutagen (`FolderEngine`). Never read or
  touch the human's own Mutagen.
- Every raw connection (a terminal, a folder) goes through `splice` (`src/hostd/splice.ts`).

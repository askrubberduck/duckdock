---
paths:
  - "src/protocol/kits.ts"
  - "src/protocol/tracker.ts"
  - "src/protocol/rpc-kits.ts"
  - "src/protocol/rpc-hub.ts"
  - "src/params-kits-schema.ts"
  - "src/params-hub-schema.ts"
  - "src/hostd/server-kits.ts"
  - "src/hostd/server-hub.ts"
  - "src/kit*.ts"
  - "src/hostd/kits.ts"
  - "src/hostd/vault.ts"
  - "src/hostd/secrets.ts"
  - "src/hostd/hub*.ts"
  - "src/hostd/folder-*.ts"
  - "src/hostd/mutagen*.ts"
  - "src/mutagen-schema.ts"
  - "src/params-folders-schema.ts"
  - "src/protocol/rpc-folders.ts"
  - "src/client/hub*.ts"
  - "src/client/kit-*.ts"
  - "src/client/folders.ts"
  - "src/app/settings-folders.tsx"
---
# Hub and kits

- A hub move is a new epoch (`moveHub`, `src/client/hub.ts`). A member takes a join, a hub's enqueue, release or
  answer only from the connection of the join that it took, in its epoch (`hub-member.ts`). An older epoch gets kind
  `hub`.
- A member with a hub puts a tracker key only with the hub's claim (`hub.ask`), from each path. The hub
  (`hub-line.ts`) decides an origin's claims only when the origin is active in its epoch. `claimFor`
  (`hub-policy.ts`) is the grant rule for hostd and the mock.
- Kits (`src/kit.ts`, `src/kit-schema.ts`) and the vault (`src/hostd/vault.ts`) live on the kits' source: `kitSource`
  (`src/client/kit-look.ts`), the hub if there is one, else `local`.
- One owner for each route. The hub's hostd places on itself and its members (`src/hostd/hub.ts`). The Mac's
  `kitSyncClient` places on the rest. A member takes `kit.apply`, `kit.drop`, `vault.put`, `vault.drop` and
  `vault.secrets` only from its hub. The human's Replace of a member's file goes through its hub (`vault.take`).
- The shared settings (`settings.dock`, `settings.labs`) have the same route. The hub's hostd relays its stored copy
  to each joined member (`relay`, `src/hostd/hub.ts`), and sends nothing if it has none. The Mac sends them to the hub
  and to the hosts outside it.
- A host has two layers of secrets (`secretLayers`, `src/hostd/secrets.ts`): its own (`secrets.json`) over the shared
  one (`secrets-shared.json`). Only `vault.secrets` writes the shared layer, whole. Redaction and a key scan take both
  values of one name (`layers`). A file of either that does not read fails closed.
- kit-sync sends the shared layer only when a hash differs, and only with each value read. `null` keeps the host's
  value, if the vault lost its own. A leave keeps the layer till the next source's sync.
- Only a removal of a host from duckdock erases its shared layer (`forgetHost`, `src/client/hub.ts`): `hub.drop` on
  its hub, then `host.forget` there. It erases `secrets-shared.json` alone, never a vault, and never on a disconnect,
  a disable or a rename. The last member stays in the hub's config but is let go, because the hub's library would
  lose its source.
- Each path that removes a host (serve, TUI, CLI, Restore to) uses `removeHost` (`src/client/hub.ts`). It refuses a
  hub that answers and has members. A hub that does not answer can go. Each open
  duckdock follows the `hosts` file (`followHosts`, `src/client/prefs.ts`), so it does not send to a removed host again.
- `hub.drop` frees the removed host's tickets at once (`letGo`, `src/hostd/hub-line.ts`), also the moving and releasing
  ones. The hub answers no ask of that host again. The host takes `hub.leave` with `removed` when it is back, and drops
  the items it had not started.
- No shared secret has a `reservedSecret` name (`src/protocol.ts`). kit-sync leaves one out, so the others still go.
- Host groups (`src/protocol/groups.ts`, the human, 2026-12-05) live on the kits' source in `groups.json`. A host
  stores its group in `HostSettings.group`. None, or a deleted one, is `main`, and `main` is never deleted. Kits and
  vault entries go to groups (`groups`, `onGroup`), never to hosts. Each side reads a host's group with `groupOf`.
- A new secret goes to `main`, an agent key saved for all hosts to the host's group. A save of an existing entry keeps
  its groups. An entry on no group is held: no host gets it till the human sends it. A secret for one host is that
  host's own; for one repository, its variables. A phone never deletes from the vault (`REMOTE_DENIED`).
- `kept` marks a kit or a file that an older build put on a list of hosts. kit-sync neither places nor drops it till
  the human assigns it. Both frontends show it with `kitRow` and `vaultRow` (`src/client/kit-look.ts`).
- A group's env and MCP servers reach a host through kit-sync (`settings.group`), from the kits' source, never through
  the dock relay. `group.put` patches them by name, so two writers keep each other's keys. A client before 0.10.0
  gets no `kit.list` or `vault.list`: it would drop every kit and the shared secrets.
- A host deletes its copy of a shared secret only while its hub does not answer (`member.down`, `secret.delete`).
  The source sends it again. Settings › Environment's shared list lives in `src/client/env-list.ts`.
- Only `src/hostd/kits.ts` writes a kit's file, one owner for each path. Release a file that the kit found and never
  wrote. Never remove it.
- What a version can run is its `exec` (`execOf`). For install.sh, MCP or frontmatter hooks it is the whole version.
  For tools alone it is their hash, with `[commands]`. Only `kit.approve` approves one, never a pack, capture, import or edit.
- A kit's tools are data in kit.toml: `[tools] items` are ids of `SETUP_ITEMS` (`src/client/setup-kit.ts`), and
  `[commands]` are the human's lines. hostd installs them (`src/hostd/kit-tools.ts`). Nothing generates an
  install.sh: that file is the human's own.
- hostd uninstalls a plugin only if a kit's run installed it (`kit_plugins`) and no kit on the host names it.
- An agent's version (`kit.agent_save`, `src/hostd/kit-agent.ts`) waits for `kit.approve` of that very version, even
  if it runs nothing (`held` in kits.json). An edit of it, a put over it or of its copy, or one that takes from it, waits too.
- `kit.edit` builds a version from the one that the editor showed (`editKit`, `src/kit.ts`). Refuse it when a
  newer version is there.
- `src/client/kit-edit.ts` owns the editor's draft, its parts as listed and its save. The app's and the TUI's editors
  render it.
- A library marked `pending` (a hub's move) places, drops and takes nothing until its copy lands.
- The vault moves only through `moveLibrary` (`src/client/kit-sync.ts`): freeze the old source, copy, then wipe it.
  hostd exports only a frozen library and imports only into an empty one that waits for that very move. Never wipe
  one that is not frozen for it. If both sides hold kits, secrets or group folders, refuse with kind `choose`. Only Start again and
  the wipe after a landed copy erase.
  The marks (`src/hostd/library-marks.ts`, for hostd and the mock) name a library by its id: `local` is another
  computer for each client. Never freeze, copy or wipe by the alias alone.
- A library moves only to a hostd that reads what it holds: `readsLibrary` (`src/protocol/hub.ts`) compares the
  target's `LibraryState.format` with the source's `needs`. New content in the library's files raises `LIBRARY_FORMAT`,
  never adds a flag. A library without it still moves to the previous release.
- A group's folders (`src/protocol/folders.ts`) name a machine by `MachineId`, its hostd's `LibraryState.id`, never by
  a host's name. `folderPathOk` is closed: a path under `~` or a known root, any other is refused. Compare its names
  through `fold` alone, as a disk does. Never add the name of one program's folder to it.
- A folder's stream between two hostds is `src/hostd/folder-link.ts`'s alone. A call names the group, the folder and its
  opening. The machine chooses its program and its root itself, from what its own human allowed. Never take a path, a
  command or a program from the center. Only the human's client sets the hub that a machine joins (`folders.hub`).
- `src/hostd/folder-host.ts` owns the folders open on a machine (`folders.allow`) and the agent of each. It checks the
  real path at each allow and each start. It makes a missing folder only as it opens it: an empty folder in place of a
  vanished one looks like a deletion. On macOS an agent never runs without its sandbox. The center names the root `~`,
  and the agent's `HOME` is the folder, so the center needs no path of the machine.
- An opening (`AllowedFolder.id`) names one real directory, and a pair's id is made of both its openings. A folder
  closed and opened again, at another path or over a moved link is a new pair without a history. With the old history
  the engine would delete on the other machines each file that the new directory lacks. Never move an opening's id.
- `src/hostd/folder-place.ts` alone asks what is at a synced folder's path. `ask` is off the main thread, for a limited
  time, with one question a path in flight. Never call a synchronous file function on such a path in a timer, a status,
  a list or a pass: a dead disk would hold all of hostd. A start and an allow ask for their own path last, after each
  other wait, then check with `now` with no await between.
- `Place.dir` tells the directory itself: its inode and the time it was made. The inode alone is not enough, as two new
  disks give the same one. Another directory in its place waits for the human.
- A folder that was away (a disk unplugged) gets a new id as it is seen away (`renewed`, `src/hostd/folder-place.ts`), and
  so does the center's copy. It goes on by itself once the very same directory is back, as a new pair: the disk may lack
  its last writes, and the old history would delete those files elsewhere. A disk that does not answer keeps its id.
- Away unseen shows only as another device number (`Place.disk`). macOS and Linux may give the same one again: such a gap
  is not caught. The home's own disk never counts as away, whatever its number.
- Each answer goes through `seen` in the step that stores it. So a new id is written before anything trusts the answer.
- Mutagen sees a vanished root late or never. So hostd checks each open folder (`limits.folderCheckMs`)
  and at each start of a stream, on both sides, and ends the stream itself.
- Only the pass of `src/hostd/folder-sync.ts` ends a pair, and only if the groups and the openings want it no more. A
  machine off line, a library that moves, a list that fails: what could not be read stays as last known and ends none.
- An await makes what a pass read before it old. So a pass asks everyone first, and then takes one view with no await in
  it: the gate, the ends and the plan come from that. After a later await, look at the gate or read the library again.
- The gate: only a pair that the last pass approved gets a stream (`pair`). A push narrows the gate at once, only a
  pass widens it. An engine that still tries an old pair gets nothing.
- A pair of a host goes to that host alone, never to a machine that joined with its id. `folders.join` refuses that id.
- A pair that halted as one side lost its folder or all its files stays stopped for good, over a restart too: `halted` is kept in the db as
  it comes. Never resume one. One stray file in the emptied folder is enough for Mutagen to delete the rest elsewhere.
  Only a new opening syncs that folder again. Forget a halt only when its pair is neither wanted nor in the engine.
- The center's own copy (`folder-copies`) has its record in the db. A lost one is an error, never a new empty one.
- The library's move is the move of the folders too, with no history (the human, 2026-12-19). `centerIs`
  (`src/hostd/library-marks.ts`) tells the three cases, for hostd and the mock. Never add a second state for it.
  - center: the library is live, and this host is in no hub. It syncs.
  - held: a move may still be undone. No stream, and nothing ends.
  - over: the library is wiped, or this host is in a hub. Every pair ends (`clear`), then what the center knew and its
    copies go. It closes no opening: the next center takes it as it is.
- `moveHub` asks before it moves while a machine is behind (kind `behind`). `moveAsk` (`src/client/scope.ts`) makes the
  question for the app and the TUI.
- The client's part: `folderRoles` (`src/client/kit-sync.ts`) alone tells the center its hosts and this computer its hub.
  `src/client/folders.ts` makes the rows of both frontends and does each act: the group first, then this computer's
  opening. An opening here starts only from an act of its human.
- The sync engine is behind `FolderEngine` (`src/hostd/folder-engine.ts`). `mutagen.ts` knows no group, hub or
  machine, and `folder-sync.ts` knows no Mutagen. Its daemon is hostd's child with its own data directory. Never read
  or touch the human's own Mutagen.
- Every raw connection (a terminal, a folder) goes through `splice` (`src/hostd/splice.ts`): one owner of the
  back-pressure and of the closing.
- A member edits `authorized_keys` only from a hostd in the default `~/.duckdock`: tests run with the real HOME.
- The vault and its files do not go into the archive (`hidden`, by device and inode).

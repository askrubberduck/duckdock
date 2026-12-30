// From source, stamp a build id like scripts/build-id.sh's so versions order by time (client/hosts/conn.ts verdict):
// the later of HEAD's commit time and the newest mtime of an edited tracked file (stable across
// launches, so a relaunch doesn't replace its own hostd). Set before protocol.ts loads; the hostd
// this spawns inherits it, so the two match exactly. No git: unset, "+dev".
import { statSync } from 'node:fs'
import { join } from 'node:path'
declare const DUCKDOCK_BUILD: string
if (typeof DUCKDOCK_BUILD !== 'string' && !process.env.DUCKDOCK_BUILD) {
  try {
    const git = (...a: string[]) =>
      Bun.spawnSync(['git', '-C', import.meta.dir, ...a], { stderr: 'ignore' }).stdout.toString()
    const [t, sha] = git('log', '-1', '--format=%ct %h').trim().split(' ')
    if (sha) {
      const root = git('rev-parse', '--show-toplevel').trim()
      const edited = git('status', '--porcelain', '-z', '--untracked-files=no')
        .split('\0')
        .filter(Boolean)
        .map((l) => l.slice(3)) // a rename's old path stats to 0
      const mtimes = edited.map((p) => {
        try {
          return Math.floor(statSync(join(root, p)).mtimeMs / 1000)
        } catch {
          return 0 // deleted
        }
      })
      process.env.DUCKDOCK_BUILD = `${Math.max(Number(t), ...mtimes)}.${sha}${edited.length ? '-dirty' : ''}`
    }
  } catch {} // no git binary
}
const { VERSION } = await import('./protocol.ts')

const [cmd, ...rest] = process.argv.slice(2)
switch (cmd) {
  case '--version':
    console.log(VERSION)
    break
  case 'hostd':
    if (rest[0] === '--osc') await (await import('./hostd/term-status.ts')).main(rest[1]!) // before hostd's own modules
    else if (rest[0] === '--folder') await (await import('./hostd/folders/bridge.ts')).main(rest.slice(1))
    else if (rest[0] === '--box') await (await import('./hostd/box/pane.ts')).main(rest.slice(1))
    else if (rest[0] === '--sim') await (await import('./hostd/screens/sim-helper.ts')).main(rest.slice(1))
    else await (await import('./hostd/main.ts')).main(rest)
    break
  case 'host':
    await (await import('./client/hosts/hosts.ts')).main(rest)
    break
  case 'usage':
    await (await import('./client/usage-cli.ts')).main(rest)
    break
  case 'kit':
    await (await import('./client/kits/cli.ts')).main(rest)
    break
  case 'factory':
    await (await import('./client/factory/cli.ts')).main(rest)
    break
  case 'pool':
    await (await import('./client/box/pool-cli.ts')).main(rest)
    break
  case 'serve':
    if (rest[0] === '--remote') await (await import('./serve/remote/remote.ts')).main()
    else if (rest[0] === '--rtc') await (await import('./serve/remote/rtc.ts')).main(rest.slice(1))
    else await (await import('./serve/main.ts')).main()
    break
  case 'remote':
    await (await import('./serve/remote/cli.ts')).main(rest)
    break
  case 'state': // hidden: `state selftest` for the release matrix
    await (await import('./client/state.ts')).main(rest)
    break
  case 'mcp': // an agent's duckdock MCP server, started by hostd (src/mcp/stdio.ts)
    await (await import('./mcp/stdio.ts')).main()
    break
  case 'hook': // hidden: an agent's hook for its own subagent start, set by hostd (src/mcp/hook.ts)
    await (await import('./mcp/hook.ts')).hook(rest)
    break
  case 'open': // a chat's BROWSER, set by hostd (src/mcp/open.ts)
    await (await import('./mcp/open.ts')).open(rest)
    break
  case 'heavy': // hidden: a heavy program of a chat in the pool (src/mcp/heavy.ts)
    await (await import('./mcp/heavy.ts')).heavy(rest)
    break
  case 'browse-keeper': // a browser's proxy port through a host, started by a client (client/hosts/browse-keeper.ts)
    await (await import('./client/hosts/browse-keeper.ts')).main(rest)
    break
  case undefined:
    await import('./tui/main.tsx')
    break
  default:
    console.error(
      'usage: duckdock [hostd [--bridge] | host add|rm|on|off|hub|unhub <ssh-alias> | host add ssh://[user@]host[:port] [--name <alias>] | host on|off local | host ls | usage | pool explain <command> | factory | kit ls|open|pack|import | serve [--remote] | remote | mcp | --version]',
    )
    process.exit(2)
}

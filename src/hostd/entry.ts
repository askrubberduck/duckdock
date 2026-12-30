// Entry for the binary deployed to hosts (`bun run dist`): only what a host runs, so the TUI, React
// and OpenTUI's native libraries stay out of it. It is also the remote panel (serve --remote, its web app embedded)
// that a host runs as PANEL. Compiled only (the build id comes from --define).
const [cmd, ...rest] = process.argv.slice(2)
switch (cmd) {
  case '--version':
    console.log((await import('../protocol.ts')).VERSION)
    break
  case 'hostd':
    if (rest[0] === '--osc') await (await import('./term-status.ts')).main(rest[1]!) // before hostd's own modules
    else if (rest[0] === '--folder') await (await import('./folders/bridge.ts')).main(rest.slice(1))
    else if (rest[0] === '--sim') await (await import('./screens/sim-helper.ts')).main(rest.slice(1))
    else await (await import('./main.ts')).main(rest)
    break
  case 'mcp': // started by hostd (trackers/trackers.ts)
    await (await import('../mcp/stdio.ts')).main()
    break
  case 'hook': // an agent's hook for its own subagent start, set by hostd (sessions/agent.ts)
    await (await import('../mcp/hook.ts')).hook(rest)
    break
  case 'open': // a chat's BROWSER, set by hostd (sessions/agent.ts)
    await (await import('../mcp/open.ts')).open(rest)
    break
  case 'heavy': // a heavy program of a chat, through the wrapper on its PATH (heavy/shim.ts)
    await (await import('../mcp/heavy.ts')).heavy(rest)
    break
  case 'serve':
    if (rest[0] === '--remote') await (await import('../serve/remote/remote.ts')).main()
    else if (rest[0] === '--rtc') await (await import('../serve/remote/rtc.ts')).main(rest.slice(1))
    else usage()
    break
  case 'remote':
    await (await import('../serve/remote/cli.ts')).main(rest)
    break
  default:
    usage()
}
function usage(): never {
  console.error(
    'usage: duckdock [hostd [--bridge] | mcp | hook | open | heavy | serve --remote | remote | --version] (host build)',
  )
  process.exit(2)
}

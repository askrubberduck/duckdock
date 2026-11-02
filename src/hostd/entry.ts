// Entry for the binary deployed to hosts (`bun run dist`): only what a host runs, so the TUI, React
// and OpenTUI's native libraries stay out of it. Compiled only (the build id comes from --define).
const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case "--version":
    console.log((await import("../protocol.ts")).VERSION);
    break;
  case "hostd":
    await (await import("./main.ts")).main(rest);
    break;
  case "mcp": // started by hostd (trackers.ts)
    await (await import("../mcp.ts")).main();
    break;
  default:
    console.error("usage: duckdock [hostd [--bridge] | mcp | --version] (host build)");
    process.exit(2);
}

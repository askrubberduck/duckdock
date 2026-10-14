import { VERSION } from "./protocol.ts";

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case "--version":
    console.log(VERSION);
    break;
  case "hostd":
    await (await import("./hostd/main.ts")).main(rest);
    break;
  case "host":
    await (await import("./client/hosts.ts")).main(rest);
    break;
  case "serve":
    await (await import("./serve/main.ts")).main();
    break;
  case undefined:
    await import("./tui/main.tsx");
    break;
  default:
    console.error("usage: duckdock [hostd [--bridge] | host add|rm <ssh-alias> | serve | --version]");
    process.exit(2);
}

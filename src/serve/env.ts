// A Finder/launchd-started app gets PATH=/usr/bin:/bin:/usr/sbin:/sbin, so tmux, claude, codex (and the
// hostd we spawn, which inherits our env) would not resolve. No TERM = not started from a terminal:
// take PATH from the user's login shell once. Imported first by serve/main.ts.
import { userInfo } from "node:os";

export function loginPath(shell = process.env.SHELL || userInfo().shell || "/bin/zsh"): string | null {
  // Markers: interactive rc files may print banners around our output.
  try {
    const r = Bun.spawnSync([shell, "-ilc", 'printf "\\n__DDPATH__%s__DDPATH__" "$PATH"'], { stdin: "ignore", stderr: "ignore", timeout: 5000 });
    return /__DDPATH__(.+?)__DDPATH__/.exec(r.stdout.toString())?.[1] ?? null;
  } catch {
    return null; // bad $SHELL: keep the inherited PATH
  }
}

if (!process.env.TERM) process.env.PATH = loginPath() ?? process.env.PATH;

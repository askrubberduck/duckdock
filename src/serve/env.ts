// A Finder/launchd-started app gets PATH=/usr/bin:/bin:/usr/sbin:/sbin, so tmux, claude, codex (and the
// hostd we spawn, which inherits our env) would not resolve. No TERM = not started from a terminal:
// take PATH from the user's login shell once. Imported first by serve/main.ts. Bun resolves executables against
// the PATH it started with, so Bun.which and Bun.spawn here get process.env passed explicitly.
import { loginPath } from "../hostd/proc.ts";

if (!process.env.TERM) process.env.PATH = await loginPath();

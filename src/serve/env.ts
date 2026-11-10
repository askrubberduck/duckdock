// A Finder/launchd-started app gets PATH=/usr/bin:/bin:/usr/sbin:/sbin, so tmux, claude, codex (and the
// hostd we spawn, which inherits our env) would not resolve. No TERM = not started from a terminal:
// take PATH from the user's login shell once. Imported first by serve/main.ts. Bun resolves executables against
// the PATH it started with, so Bun.which and Bun.spawn here get process.env passed explicitly. A read that failed
// (in time for the desktop's start) is tried again in the background, with longer to answer.
import { loginPath } from '../hostd/proc.ts'

const again = (why: string) => {
  console.error(`duckdock serve: login PATH not read, trying again: ${why}`)
  void loginPath(undefined, undefined, (w) => console.error(`duckdock serve: login PATH not read: ${w}`), 15_000).then(
    (p) => void (process.env.PATH = p),
  )
}
if (!process.env.TERM) process.env.PATH = await loginPath(undefined, undefined, again)

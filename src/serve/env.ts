// A Finder/launchd-started app gets PATH=/usr/bin:/bin:/usr/sbin:/sbin, so tmux, claude, codex (and the
// hostd we spawn, which inherits our env) would not resolve. No TERM = not started from a terminal:
// take PATH from the user's login shell once. Imported first by serve/main.ts. Bun resolves executables against
// the PATH it started with, so Bun.which and Bun.spawn here get process.env passed explicitly. A read that failed
// (in time for the desktop's start) is tried again in the background, with longer to answer.
import { loginPath } from '../hostd/proc.ts'
import { ALIVE } from '../protocol.ts'

// A test's ALIVE ("pingMs,deadMs"): serve runs in its own process.
const alive = process.env.DUCKDOCK_TEST_ALIVE?.split(',').map(Number)
if (alive) Object.assign(ALIVE, { pingMs: alive[0], deadMs: alive[1] })

const again = (why: string) => {
  console.error(`duckdock serve: login PATH not read, trying again: ${why}`)
  void loginPath(undefined, undefined, (w) => console.error(`duckdock serve: login PATH not read: ${w}`), 15_000).then(
    (p) => void (process.env.PATH = p),
  )
}
if (!process.env.TERM) process.env.PATH = await loginPath(undefined, undefined, again)
// launchd gives no locale either: tmux in a local pty prints non-ASCII as _, zsh cannot edit it. LC_CTYPE: the charset
// only, not the language of messages. Local only: ssh sends LC_* on, to a host that may lack en_US.UTF-8.
const { LC_ALL, LC_CTYPE, LANG } = process.env
export const localeOf = (host: string) =>
  host === 'local' && !(LC_ALL || LC_CTYPE || LANG) ? { LC_CTYPE: 'en_US.UTF-8' } : {}

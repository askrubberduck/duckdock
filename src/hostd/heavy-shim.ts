// The wrappers of the heavy programs (heavy-class.ts), first on the PATH of a chat's agent: one script under each name.
// It runs the real program itself unless that may be heavy; then `duckdock heavy` asks hostd (mcp-heavy.ts). What a heavy
// program starts finds no wrapper: its PATH has none.
import { appendFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { hadLine } from '../heavy-had.ts'
import { HEAVY_NOT } from '../protocol.ts'
import { quote } from '../shell-words.ts'
import { self } from './bridge.ts'
import { HEAVY_NAMES } from './heavy-class.ts'
import { runFile, which } from './proc.ts'

// A stdin that is no device is input for it, and an interactive one never comes from an agent's shell.
const script = (exe: string, ask: string) => `#!/bin/sh
n=\${0##*/} d=\${0%/*} r= IFS=:
set -f
for x in $PATH; do
  [ "$x" != "$d" ] && [ -x "$x/$n" ] && [ ! -d "$x/$n" ] && r=$x/$n && break
done
unset IFS
set +f
[ "$r" ] || { echo "$n: command not found" >&2; exit 127; }
case "$n:$1" in
  bun:test|bun:run|bun:x|npm:t|npm:test|npm:run|npm:exec|go:test|go:vet|go:build|uv:run) ;;
  bun:*|npm:*|go:*|uv:*) exec "$r" "$@" ;;
esac
[ -c /dev/stdin ] && [ -x ${exe} ] || exec "$r" "$@"
${ask} "$d" "$r" "$n" "$@" <&0 &
p=$!
trap 'kill -TERM $p 2>/dev/null' TERM INT HUP
wait $p
c=$?
while kill -0 $p 2>/dev/null; do wait $p; c=$?; done
trap - TERM INT HUP
[ $c = ${HEAVY_NOT} ] && exec "$r" "$@"
exit $c
`

export type Shim = { dir: string; envFile: string }
// at: the dir of this chat's; file: its token's; env: its agent's. What env has, and what the shell's profile adds, is
// no part of a command line: it goes nowhere (heavy-had.ts).
export function makeShim(at: string, file: string, env: Record<string, string | undefined>): Shim {
  const dir = join(at, 'bin'),
    envFile = join(at, 'env.sh'),
    run = join(at, 'run')
  rmSync(at, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const exe = [...self(), 'heavy', file].map(quote)
  writeFileSync(run, script(exe[0]!, exe.join(' ')), { mode: 0o700 })
  const had = join(at, 'had')
  writeFileSync(had, Object.entries(env).map(hadLine).join(''), { mode: 0o600 })
  // Codex reads no env.sh: what its shell adds by itself (~/.zshenv)
  void runFile([env.SHELL || '/bin/sh', '-c', 'env'], { env, timeoutMs: 5000 })
    .then((r) =>
      appendFileSync(
        had,
        [...r.stdout.matchAll(/^([A-Za-z_]\w*)=(.*)$/gm)].map((m) => hadLine([m[1]!, m[2]])).join(''),
      ),
    )
    .catch(() => {}) // the chat went meanwhile
  // a name that is not installed stays unknown to the shell
  for (const n of HEAVY_NAMES) if (which(n, env.PATH)) symlinkSync(run, join(dir, n))
  const more = env.CLAUDE_ENV_FILE // the human's own settings may name one
  writeFileSync(
    envFile,
    `${more ? `. ${quote(more)}\n` : ''}export PATH=${quote(dir)}:"$PATH"
export DUCKDOCK_HAD="$(env | sed -n 's/^\\([A-Za-z_][A-Za-z0-9_]*\\)=.*/\\1/p')"\n`,
    { mode: 0o600 },
  )
  return { dir, envFile }
}

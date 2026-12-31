// The wrappers of the heavy programs (heavy/class.ts), first on the PATH of a chat's agent: one script under each name.
// It runs the real program itself unless that may be heavy; then `duckdock heavy` asks hostd (mcp/heavy.ts). What a heavy
// program starts finds no wrapper: its PATH has none.
import { appendFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

import { quote } from '../../lib/shell-words.ts'
import { hadLine } from '../../mcp/heavy-had.ts'
import { self } from '../../node/bridge.ts'
import { runFile, which } from '../../node/proc.ts'
import { HEAVY_NOT } from '../../protocol.ts'
import { HEAVY_NAMES } from './class.ts'

// A hostd that a chat of another one started has that chat's wrappers on its PATH too. No wrapper is the real program: two
// would call each other for ever.
// A stdin that is no device is input for it, and an interactive one never comes from an agent's shell.
const script = (exe: string, ask: string) => `#!/bin/sh
n=\${0##*/} d=\${0%/*} r= IFS=:
set -f
for x in $PATH; do
  case $x in "$d"|*.heavy/bin) continue ;; esac
  [ -x "$x/$n" ] && [ ! -d "$x/$n" ] && r=$x/$n && break
done
unset IFS
set +f
[ "$r" ] || { echo "$n: command not found" >&2; exit 127; }
case "$n:$1" in
  bun:test|bun:run|bun:x|npm:t|npm:test|npm:run|npm:exec|go:test|go:vet|go:build|uv:run) ;;
  bun:*|npm:*|go:*|uv:*) exec "$r" "$@" ;;
  node:*) case " $* " in *" --test "*) ;; *) exec "$r" "$@" ;; esac ;;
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

// A command line may put another dir in front of PATH (a node of nvm's): a function of the shell wins over any PATH, and
// its wrapper still finds the program by the PATH of that moment. An alias of that name would break the function's
// definition, so it goes first.
const functions = (dir: string, names: string[]) => {
  const one = (n: string) => {
    const w = quote(join(dir, n))
    return `${n}() { if [ -x ${w} ]; then ${w} "$@"; else command ${n} "$@"; fi; }`
  }
  return names.length ? `unalias ${names.join(' ')} 2>/dev/null || :\neval ${quote(names.map(one).join('\n'))}` : ':'
}
// Before each command the wrappers go to the front of PATH again, so nohup, timeout and a shell in the shell find them
// too. zsh looks once for a whole a && b: there the functions hold. dash has no such trap.
const front = (dir: string) => `if [ -n "\${ZSH_VERSION-}\${BASH_VERSION-}" ]; then
[ -z "\${BASH_VERSION-}" ] || set -T
trap ${quote(`case $PATH in ${quote(dir)}:*) ;; *) PATH=${quote(dir)}:$PATH ;; esac`)} DEBUG
fi`
const first = (dir: string, names: string[]) => `${functions(dir, names)}
export PATH=${quote(dir)}:"$PATH"
${front(dir)}
export DUCKDOCK_HAD="$(env | sed -n 's/^\\([A-Za-z_][A-Za-z0-9_]*\\)=.*/\\1/p')"`
// The human's shell under its own name, for an agent that starts each command in a login shell (grok), whose files sort PATH
// again: what it runs (-c) begins with the wrappers in front, and with the names that the shell has by then.
const shell = (exe: string, begin: string) => `#!/bin/sh
i=$# c=
while [ $i -gt 0 ]; do
  x=$1 i=$((i-1)); shift
  [ "$c" = 1 ] && c=2 x=${quote(`${begin}; `)}$x
  [ "$c" ] || case $x in --*) ;; -*c) c=1 ;; esac
  set -- "$@" "$x"
done
exec ${quote(exe)} "$@"
`
const SHELLS = ['zsh', 'bash', 'sh', 'dash', 'ksh']

// had: what is no part of a command line, by its digest
type Shim = { dir: string; envFile: string; had: string; shell?: string }
// at: the dir of this chat's; file: its token's; env: its agent's. What env has, and what the shell's profile adds, is
// no part of a command line: it goes nowhere (mcp/heavy-had.ts).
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
  const names = HEAVY_NAMES.filter((n) => which(n, env.PATH)),
    begin = first(dir, names)
  for (const n of names) symlinkSync(run, join(dir, n))
  const more = env.CLAUDE_ENV_FILE // the human's own settings may name one
  writeFileSync(envFile, `${more ? `. ${quote(more)}\n` : ''}${begin}\n`, { mode: 0o600 })
  const own = env.SHELL
  if (!own || !SHELLS.includes(basename(own))) return { dir, envFile, had }
  const its = join(at, 'sh', basename(own))
  mkdirSync(join(at, 'sh'), { mode: 0o700 })
  writeFileSync(its, shell(own, begin), { mode: 0o700 })
  return { dir, envFile, had, shell: its }
}

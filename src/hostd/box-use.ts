// What a command in a container took: read in the container itself, from its cgroup, so each engine tells it the same
// way.

// cores: used on average. memory: its peak in bytes, none if nothing told it.
export type BoxUse = { cores: number; memory?: number }

// The line that tells it, past the command's own output on its stderr. \x1e: no program's text.
const MARK = '\x1educkdock-use'
// Memory is what the kernel cannot take back at once, as `docker stats` counts it, sampled: the cgroup's own peak is the
// container's since its start, and counts the files it read. Nothing readable there: no line, and the command runs.
// The names are its own: a shell exports again a variable that came with the command. trap: a script that signals its own
// group (kill 0) leads none here, and its code is its own.
const MEASURE = `dd_c=/sys/fs/cgroup; dd_f="$HOME/.duckdock-use-$$"
dd_cpu() { while read -r dd_k dd_v; do [ "$dd_k" = usage_usec ] && echo "$dd_v" && return; done; } 2>/dev/null
dd_a=$(dd_cpu 2>/dev/null <$dd_c/cpu.stat)
[ "$dd_a" ] || exec "$@"
{ dd_m=0; while read -r dd_n <$dd_c/memory.current; do
  while read -r dd_k dd_v; do [ "$dd_k" = inactive_file ] && dd_n=$((dd_n - dd_v)) && break; done <$dd_c/memory.stat
  [ "$dd_n" -gt "$dd_m" ] && dd_m=$dd_n && echo "$dd_m" >"$dd_f"
  sleep 0.5 || sleep 1
done; } </dev/null >/dev/null 2>&1 &
dd_p=$!
trap : TERM INT HUP
"$@"
dd_r=$?
kill $dd_p 2>/dev/null
dd_m=; { read -r dd_m <"$dd_f"; rm -f "$dd_f"; } 2>/dev/null
printf '${MARK} %s %s\\n' "$(($(dd_cpu <$dd_c/cpu.stat) - dd_a))" "$dd_m" >&2
exit $dd_r`
export const measured = (argv: string[]) => ['sh', '-c', MEASURE, 'sh', ...argv]

const LINE = new RegExp(`${MARK} (\\d+) (\\d*)\\n`)
// output without that line, and what it says of a command of ms.
export function readUse(output: string, ms: number): { output: string; use?: BoxUse } {
  const at = output.lastIndexOf(MARK),
    m = at < 0 ? null : LINE.exec(output.slice(at))
  if (!m) return { output }
  const memory = Number(m[2])
  return {
    output: output.slice(0, at) + output.slice(at + m[0].length),
    use: { cores: Number(m[1]) / 1000 / Math.max(1, ms), ...(memory > 0 && { memory }) },
  }
}

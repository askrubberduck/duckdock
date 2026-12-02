#!/bin/sh
# One heavy test run per machine: each spawns hostds, tmux and git by the hundred, and two at once saturate the CPU.
# A kernel lock on fd 9, which the exec passes to bun: it lasts as long as the run, and a killed run releases it. flock is
# util-linux (Linux, brew); macOS ships lockf.
# Half the cores: a worker per core flakes the timing tests even alone (8 of 8 failed 1–3 per run, 4 of 8 none).
base="${TMPDIR:-/tmp}"
base="${base%/}"
n=$(( $(getconf _NPROCESSORS_ONLN) / 2 )); [ "$n" -ge 1 ] || n=1
exec 9>>"$base/duckdock-test.lock" || exit 1
if command -v flock >/dev/null; then flock 9; else lockf 9; fi || exit 1
# The run's temp files go to a dir of its own. Under the lock the others are dead runs': a killed one cleans nothing up.
# (bun's main process holds the lock: after a SIGKILL of it alone, its workers lose their files.)
# Short: a unix socket path has a length limit. The chmod: a test may leave a dir that cannot be written.
# A killed run leaves tmux servers: the TUI harness's (-S in ddt.*, found by argv) and some tests' in /tmp/dd-{terms,ctl,tp,gone}-*.
# Stop them before their dirs go, or the sockets go too. (/tmp/ is a symlink on macOS: find needs the slash.)
pkill -u "$(id -u)" -f "^tmux -S $base/ddt\." 2>/dev/null
find "$base/" -maxdepth 1 -type d -name 'ddt.??????' -user "$(id -u)" -exec chmod -R u+rwx {} \; -exec rm -rf {} \; 2>/dev/null
for d in $(find /tmp/ -maxdepth 1 -type d \( -name 'dd-terms-??????' -o -name 'dd-ctl-??????' -o -name 'dd-tp-??????' -o -name 'dd-gone-??????' \) -user "$(id -u)" 2>/dev/null); do
  find "$d" -type s -exec tmux -S {} kill-server \; 2>/dev/null
  chmod -R u+rwx "$d"; rm -rf "$d"
done
TMPDIR=$(mktemp -d "$base/ddt.XXXXXX") || exit 1
export TMPDIR
exec bun test --parallel=$n --timeout 15000 "$@"

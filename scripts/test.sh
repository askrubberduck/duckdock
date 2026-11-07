#!/bin/sh
# One heavy test run per machine: each spawns hostds, tmux and git by the hundred, and two at once saturate the CPU.
# A kernel lock: atomic, and a killed run releases it. flock is util-linux (Linux, brew); lockf ships with macOS.
# Half the cores: a worker per core flakes the timing tests even alone (8 of 8 failed 1–3 per run, 4 of 8 none).
lock="${TMPDIR:-/tmp}/duckdock-test.lock"
n=$(( $(getconf _NPROCESSORS_ONLN) / 2 )); [ "$n" -ge 1 ] || n=1
run="bun test --parallel=$n --timeout 15000"
if command -v flock >/dev/null; then exec flock "$lock" $run "$@"; fi
exec lockf "$lock" $run "$@"

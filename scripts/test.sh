#!/bin/sh
# One heavy test run per machine: each spawns hostds, tmux and git by the hundred, and two at once saturate the CPU.
# A kernel lock: atomic, and a killed run releases it. flock is util-linux (Linux, brew); lockf ships with macOS.
lock="${TMPDIR:-/tmp}/duckdock-test.lock"
if command -v flock >/dev/null; then exec flock "$lock" bun test --parallel --timeout 15000 "$@"; fi
exec lockf "$lock" bun test --parallel --timeout 15000 "$@"

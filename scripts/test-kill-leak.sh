#!/bin/sh
# Kills `bun run test` mid-run, by SIGINT and by SIGTERM, once src/kill-leak.fixture.ts has a bridge-started hostd, a
# git repo and a TUI's tmux server up; then nothing the run started may be left. The run gets a private TMPDIR (and
# TMUX_TMPDIR), so a leftover is a process holding a file there (lsof: a hostd's socket and log, a git's cwd) or
# naming it (pgrep: a tmux server). Exit 1 lists them, and kills them.
cd "$(dirname "$0")/.." || exit 1
fail=0
for sig in INT TERM; do
  T=$(cd "$(mktemp -d /tmp/dd-kill-XXXX)" && pwd -P) # short: a unix socket path has a length limit
  TMPDIR=$T TMUX_TMPDIR=$T bun run test ./src/kill-leak.fixture.ts >"$T.log" 2>&1 &
  run=$!
  i=0
  until grep -q '^UP' "$T.log"; do
    i=$((i + 1))
    if [ $i -gt 600 ] || ! kill -0 $run 2>/dev/null; then echo "SIG$sig: the fixture never came up:"; cat "$T.log"; fail=1; break; fi
    sleep 0.1
  done
  kill -$sig $run
  wait $run
  left=""
  for i in 1 2 3 4 5 6 7 8 9 10; do # what stops on its own gets 5 s
    left=$({ lsof -t +D "$T" 2>/dev/null; pgrep -f "$T"; } | sort -u)
    [ -z "$left" ] && break
    sleep 0.5
  done
  if [ -n "$left" ]; then
    echo "SIG$sig: left running:"
    ps -o pid=,command= -p "$(echo $left | tr ' ' ,)"
    kill -9 $left 2>/dev/null
    fail=1
  else
    echo "SIG$sig: nothing left"
  fi
  rm -rf "$T" "$T.log"
done
exit $fail

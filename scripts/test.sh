#!/bin/sh
# One heavy test run per machine: each spawns hostds, tmux and git by the hundred, and two at once saturate the CPU.
# Half the cores: a worker per core flakes the timing tests even alone (8 of 8 failed 1–3 per run, 4 of 8 none).
. "$(dirname "$0")/lock.sh"
n=$(( $(getconf _NPROCESSORS_ONLN) / 2 )); [ "$n" -ge 1 ] || n=1
lock duckdock-test
# The run's temp files go to a dir of its own. Under the lock the others are dead runs': a killed one cleans nothing up.
# (bun's main process holds the lock: after a SIGKILL of it alone, its workers lose their files.)
# Short: a unix socket path has a length limit. The chmod: a test may leave a dir that cannot be written.
# A killed run leaves tmux servers: the TUI harness's (-S in ddt.*, found by argv) and some tests' in /tmp/dd-{terms,ctl,tp,gone}-*.
# Stop them before their dirs go, or the sockets go too. (/tmp/ is a symlink on macOS: find needs the slash.)
# Those in /tmp only once an hour old: a bare bun test of a file takes no lock, and its tmux may be at work now.
pkill -u "$(id -u)" -f "^tmux -S $base/ddt\." 2>/dev/null
find "$base/" -maxdepth 1 -type d -name 'ddt.??????' -user "$(id -u)" -exec chmod -R u+rwx {} \; -exec rm -rf {} \; 2>/dev/null
for d in $(find /tmp/ -maxdepth 1 -type d \( -name 'dd-terms-??????' -o -name 'dd-ctl-??????' -o -name 'dd-tp-??????' -o -name 'dd-gone-??????' \) -user "$(id -u)" -mmin +60 2>/dev/null); do
  find "$d" -type s -exec tmux -S {} kill-server \; 2>/dev/null
  chmod -R u+rwx "$d"; rm -rf "$d"
done
# What else a killed run started and nobody stopped: the processes with its TMPDIR=, not each that names a path in it.
ps eww -U "$(id -u)" -o pid=,command= 2>/dev/null | grep -E " TMPDIR=$base/ddt\.[A-Za-z0-9]{6}( |\$)" | awk '{ print $1 }' |
  xargs kill -9 2>/dev/null
# Its containers, then their networks and images (hostd/box/docker.ts labels), once an hour old, as above.
if command -v docker >/dev/null; then
  old=$(($(date +%s) - 3600))
  for k in container network image; do
    case $k in container) all=-a ;; *) all= ;; esac
    docker $k ls $all -q --no-trunc --filter label=duckdock.test 2>/dev/null | sort -u | while read -r x; do
      case $k in network) l=.Labels ;; *) l=.Config.Labels ;; esac
      at=$(docker $k inspect -f "{{index $l \"duckdock.test\"}}" "$x" 2>/dev/null)
      [ "${at:-$old}" -lt "$old" ] 2>/dev/null || continue
      case $k in container) docker rm -fv "$x" ;; network) docker network rm "$x" ;; image) docker rmi -f "$x" ;; esac
    done >/dev/null 2>&1
  done
fi
TMPDIR=$(mktemp -d "$base/ddt.XXXXXX") || exit 1
export TMPDIR
exec bun test --parallel=$n --timeout 15000 "$@"

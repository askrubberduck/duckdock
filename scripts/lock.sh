# Sourced: lock <name> waits for the machine's lock of that name and keeps it on fd 9, which an exec passes on: it lasts
# as long as the run, and a killed run releases it. flock is util-linux (Linux, brew); macOS ships lockf.
base="${TMPDIR:-/tmp}"
base="${base%/}"
lock() {
  exec 9>>"$base/$1.lock" || exit 1
  if command -v flock >/dev/null; then flock 9; else lockf 9; fi || exit 1
}

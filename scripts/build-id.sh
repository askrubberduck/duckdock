#!/bin/sh
# Build id baked into compiled binaries: <epoch>.<short HEAD>[-dirty.<hash of uncommitted changes>].
# Clients replace only hostds built earlier (client/hosts/conn.ts verdict). Run once per build: every binary of
# one build (sidecar, per-platform hostds) must carry the same id. Separate runs differ only in epoch,
# which is harmless (the later one wins). Untracked files don't count toward -dirty.
t=$(date +%s)
id=$(git rev-parse --short HEAD 2>/dev/null) || { echo "$t.nogit"; exit; }
git diff --quiet HEAD || id="$id-dirty.$(git diff HEAD | git hash-object --stdin | cut -c1-7)"
echo "$t.$id"

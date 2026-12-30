#!/bin/sh
# Builds the Linux .deb for docker's own arch into dist/linux/. No AppImage: linuxdeploy patchelfs the
# bun-compiled sidecar, which corrupts it (ldd fails).
# Cargo registry/target and node_modules live in the named volume, so reruns are incremental.
set -eu
cd "$(dirname "$0")/../.."
mkdir -p dist/linux
build=$(sh scripts/build-id.sh) # here: in the container a worktree's .git points nowhere
docker build -t duckdock-linux-build desktop/linux
docker run --rm --cpus 3 --memory 3g -v "$PWD:/src:ro" -v "$PWD/dist/linux:/out" -v duckdock-linux-cache:/cache \
  -e CARGO_HOME=/cache/cargo -e CARGO_TARGET_DIR=/cache/target -e CARGO_BUILD_JOBS=2 -e BUILD="$build" \
  duckdock-linux-build sh -euc '
    rsync -a --delete --exclude node_modules --exclude dist --exclude target --exclude binaries /src/ /cache/src/
    cd /cache/src && bun install --frozen-lockfile --os="*" --cpu="*"
    triple=$(rustc -vV | sed -n "s/^host: //p")
    bun run app:pack
    for t in linux-x64 linux-arm64 darwin-arm64; do bun build --compile --no-compile-autoload-bunfig --no-compile-autoload-dotenv --minify --target=bun-$t --define DUCKDOCK_BUILD=\"$BUILD\" src/hostd/entry.ts dist/app.pack --outfile dist/duckdock-host-$t; done
    zstd -19 -T0 -qfk dist/duckdock-host-linux-x64 dist/duckdock-host-linux-arm64 dist/duckdock-host-darwin-arm64
    bun scripts/notices.ts
    mkdir -p desktop/src-tauri/binaries
    bun build --compile --no-compile-autoload-bunfig --no-compile-autoload-dotenv --minify --define DUCKDOCK_BUILD=\"$BUILD\" src/main.ts --outfile desktop/src-tauri/binaries/duckdock-$triple
    bun run app:build
    cd desktop && bunx @tauri-apps/cli@2.13.1 build
    cp /cache/target/release/bundle/deb/*.deb /out/'

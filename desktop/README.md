# duckdock desktop (Tauri 2)

`src-tauri/` is a thin shell: it starts the bundled `duckdock serve` sidecar (`Contents/MacOS/duckdock`),
serves the web UI from `dist/app`, and stops the sidecar on exit (a killed app closes serve's stdin, which
also stops it). The host builds `dist/duckdock-host-{linux-x64,linux-arm64,darwin-arm64}` (`src/hostd/entry.ts`: hostd and the
remote panel, no TUI) ship zstd-packed in `Contents/Resources` for `host add` and a panel move; a host without `zstd`
gets them gzipped on the way. `zstd` must be on the build machine (`brew install zstd`).

```sh
export PATH=/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH
bun run desktop:build   # all host builds + sidecar + app:build + tauri build (macOS arm64)
open desktop/src-tauri/target/release/bundle/macos/duckdock.app
bun run desktop:dev     # sidecar + app:build + tauri dev
```

Commands for the UI (`invoke` from `@tauri-apps/api/core`):

- `invoke<string>("endpoint")` -> `{"port","token"}` JSON line of serve; rejects with the reason when
  serve did not start (the shell also replaces the page with that message).
- `invoke("notify", { title, body })` -> system notification (for approval_request / turn_end while unfocused).

Launched from Finder, serve takes PATH from the login shell (`src/serve/env.ts`).

Linux (.deb for docker's own arch; `desktop/src-tauri/tauri.linux.conf.json` overrides the bundle targets):

```sh
desktop/linux/build.sh   # -> dist/linux/duckdock_<ver>_<arch>.deb; cache in docker volume duckdock-linux-cache
```

The .deb installs `/usr/bin/duckdock-app` + sidecar `/usr/bin/duckdock`, host builds in `/usr/lib/duckdock`.
No AppImage: linuxdeploy patchelfs the bun-compiled sidecar and corrupts it.

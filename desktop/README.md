# duckdock desktop (Tauri 2)

`src-tauri/` is a thin shell: it starts the bundled `duckdock serve` sidecar (`Contents/MacOS/duckdock`),
serves the web UI from `dist/app`, and stops the sidecar on exit (a killed app closes serve's stdin, which
also stops it). `dist/duckdock-linux-{x64,arm64}` ship in `Contents/Resources` for `host add`.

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

# duckdock desktop (Tauri 2)

`src-tauri/` is a thin shell:

- It starts the bundled `duckdock serve` sidecar (`Contents/MacOS/duckdock`).
- It serves the web UI from `dist/app`.
- It stops the sidecar on exit. A killed app closes serve's stdin, which also stops the sidecar.

The host builds are `dist/duckdock-host-{linux-x64,linux-arm64,darwin-arm64}` (`src/hostd/entry.ts`). They contain hostd
and the remote panel, but no TUI. The app carries them in `Contents/Resources`, packed with zstd, for `host add` and a
panel move. If a host has no `zstd`, it gets them in gzip format.

Before you build on macOS, install [Bun](https://bun.sh), Rust (`rustup`) and `zstd` (`brew install zstd`). The host
builds need the packages of each platform, so install them all:

```sh
bun install --os='*' --cpu='*'
export PATH=/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH
bun run desktop:build   # all host builds + sidecar + app:build + tauri build (macOS arm64)
open desktop/src-tauri/target/release/bundle/macos/duckdock.app
bun run desktop:dmg     # the built app -> dist/duckdock-macos-arm64.dmg
bun run desktop:dev     # sidecar with the web UI + tauri dev
```

## Signature

`desktop:build` signs the app, its sidecar, the macOS CLI and the macOS host builds (`scripts/mac-sign.sh`). It uses the
`duckdock self-signed` certificate from the login keychain. macOS ties the permissions that the human gave to this
certificate, so an update keeps them. Without the certificate, the build gets an ad-hoc signature, and `release.sh`
refuses.

Gatekeeper does not trust this certificate, so the cask still removes the quarantine flag. To use a Developer ID, give
it in `APPLE_SIGNING_IDENTITY`. Notarization then also needs `hardenedRuntime` and JIT entitlements for the Bun sidecar.

Create the certificate one time. A new certificate makes macOS ask for the permissions again. For this reason, keep a
copy of the `.p12` and its password in a password manager.

```sh
d=$(mktemp -d) && cd "$d"
/usr/bin/openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -keyout key.pem -out cert.pem \
  -config /dev/stdin <<'CNF'
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = duckdock self-signed
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CNF
/usr/bin/openssl pkcs12 -export -inkey key.pem -in cert.pem -name "duckdock self-signed" -out duckdock.p12
security import duckdock.p12 -k ~/Library/Keychains/login.keychain-db -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -l "duckdock self-signed" ~/Library/Keychains/login.keychain-db
```

Then:

1. Save `duckdock.p12`.
2. Delete the directory.
3. In the repo, run `sh scripts/mac-sign.sh check`. If the certificate works, the script prints no error.
4. If macOS asks for the key, select "Always Allow". A prompt during a release stops the release.

## Commands for the UI

The web UI calls the shell with Tauri's `invoke` (`src/app/tauri.ts`):

- `invoke<string>("endpoint")` returns the `{"port","token"}` JSON line of serve. If serve did not start, the command
  rejects with the reason. The shell also replaces the page with that message.
- `invoke("notify", { title, body, key? })` shows a system notification. A click on one with a `key` opens its chat.
- `invoke("badge", { n })` sets the count on the Dock icon. 0 clears it.
- `invoke("relaunch")` stops serve and starts the app again, after an update.
- `clipboard_kind` and `clipboard_write` work with the system clipboard (`src-tauri/src/clipboard.rs`).

If you start the app from Finder, serve takes PATH from the login shell (`src/serve/env.ts`).

## Linux

This script needs Docker. It makes a `.deb` for docker's own architecture.
`desktop/src-tauri/tauri.linux.conf.json` overrides the bundle targets:

```sh
desktop/linux/build.sh   # -> dist/linux/duckdock_<ver>_<arch>.deb; cache in docker volume duckdock-linux-cache
```

The `.deb` installs `/usr/bin/duckdock-app` and the sidecar `/usr/bin/duckdock`. It puts the host builds in
`/usr/lib/duckdock`. There is no AppImage: linuxdeploy runs patchelf on the bun-compiled sidecar and corrupts it.

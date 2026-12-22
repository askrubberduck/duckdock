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

## Signature

`desktop:build` signs the app, its sidecar, the macOS CLI and the macOS host binaries with the `duckdock self-signed` certificate from
the login keychain (`scripts/mac-sign.sh`). macOS ties the permissions that the human gave to this certificate, so an
update keeps them. Without the certificate the build is ad-hoc signed, and `release.sh` refuses.

Gatekeeper does not trust this certificate: the cask still removes the quarantine flag. A Developer ID goes in through
`APPLE_SIGNING_IDENTITY`. Notarization then also needs `hardenedRuntime` and JIT entitlements for the Bun sidecar.

Create the certificate one time. A new certificate makes macOS ask for the permissions again, so keep a copy of the
`.p12` and its password in a password manager.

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

Save `duckdock.p12`, then delete the directory. In the repo, `sh scripts/mac-sign.sh check` prints no error when the
certificate works. If macOS asks for the key, select "Always Allow": a prompt in a release stops it.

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

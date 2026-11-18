# Debian 12 = oldest base with webkit2gtk-4.1 (Tauri's advice: build on the oldest system you support).
FROM rust:1-bookworm
# Tauri 2 Linux prerequisites (v2.tauri.app/start/prerequisites) + xvfb/imagemagick for the smoke run.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev \
      libayatana-appindicator3-dev librsvg2-dev rsync zstd xvfb xauth imagemagick procps dbus-x11 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=oven/bun:1.4.3 /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s bun /usr/local/bin/bunx

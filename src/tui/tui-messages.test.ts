import { test } from "bun:test";
import { tuiHarness } from "./tui-harness.ts";

const { tmux, until, keys, launch } = tuiHarness();

// The demo's "Long refactor" chat ends on another chat's message waiting for its user: /deliver sends it on, as the
// app's Deliver; then nothing is left for /discard (hostd says so: the chat's older events are not loaded).
test.skipIf(!Bun.which("tmux"))(
  "a waiting message from another chat: /deliver relays it, /discard then finds none",
  async () => {
    launch();
    await until("the workspaces", (s) => s.includes("Request logging"));
    await keys("C-k");
    tmux("send-keys", "-t", "tui", "-l", "Long refactor");
    await until("the chat in the palette", (s) => s.includes("Long refactor, many turns"));
    await keys("Enter");
    await until(
      "the waiting message",
      (s) =>
        s.includes("✉ Message from chat clean build dir · app") && s.includes("waiting for you: /deliver or /discard"),
    );
    await keys("Enter"); // the workspaces row: into its composer
    tmux("send-keys", "-t", "tui", "-l", "/deliver");
    await until("the command", (s) => /\/deliver\s+deliver the oldest waiting message/.test(s));
    await keys("Enter");
    await until(
      "delivered",
      (s) =>
        s.includes("⎿  delivered") &&
        s.includes("✉ from chat clean build dir · app · delivered") &&
        !s.includes("waiting for you"),
    );
    tmux("send-keys", "-t", "tui", "-l", "/discard");
    await until("the command", (s) => /\/discard\s+discard the oldest waiting message/.test(s));
    await keys("Enter");
    await until("nothing left", (s) => s.includes("no message waiting in session"));
  },
  30_000,
);

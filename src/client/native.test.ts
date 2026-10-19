import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeCmd, withDir } from "./native.ts";

test("an agent given by path runs with its dir first in PATH; a bare name as is", () => {
  const dir = mkdtempSync(join(tmpdir(), "duckdock-agent-"));
  writeFileSync(join(dir, "claude"), '#!/bin/sh\necho "${PATH%%:*} $*"\n', { mode: 0o755 });
  const r = Bun.spawnSync(nativeCmd("claude", "s1", join(dir, "claude")));
  expect(r.stdout.toString().trim()).toBe(`${dir} --resume s1`);
  expect(withDir(["codex", "login"])).toEqual(["codex", "login"]);
  rmSync(dir, { recursive: true });
});

import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loginPath } from "./env.ts";

test("loginPath reads PATH from a chatty login shell", () => {
  const sh = join(mkdtempSync(join(tmpdir(), "dd-env-")), "sh");
  writeFileSync(sh, '#!/bin/sh\necho "welcome banner"\nPATH=/opt/x/bin:/usr/bin\n[ "$1" = -ilc ] && eval "$2"\necho trailing\n');
  chmodSync(sh, 0o755);
  expect(loginPath(sh)).toBe("/opt/x/bin:/usr/bin");
  expect(loginPath("/nonexistent/shell")).toBeNull();
});

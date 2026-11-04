import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODE_MS, JOURNAL, openDevices } from "./devices.ts";

const dir = await mkdtemp(join(tmpdir(), "dd-devices-"));
afterAll(() => rm(dir, { recursive: true, force: true }));
const d = openDevices(dir);

test("a code: one try, right or wrong, for five minutes; a token kept hashed", () => {
  const code = d.issue("phone");
  expect(code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
  expect(d.pair("AAAAAAAA", "me@x")).toBeUndefined();
  expect(d.pair(code, "me@x")).toBeUndefined(); // the wrong try used it up
  const ok = d.pair(d.issue("phone"), "me@x")!;
  expect(d.byToken(ok.token)).toMatchObject({ id: ok.device, name: "phone", login: "me@x", seen: null });
  const again = d.issue("x");
  expect(d.pair(again, "me@x")).toBeDefined();
  expect(d.pair(again, "me@x")).toBeUndefined(); // reused
  expect(d.pair(d.issue("x", Date.now() - CODE_MS - 1), "me@x")).toBeUndefined(); // expired
  expect(d.pair(d.issue("x"), "")).toBeUndefined(); // no tailnet login
  const first = d.issue("x");
  d.issue("x"); // replaces it
  expect(d.pair(first, "me@x")).toBeUndefined();
  expect(readFileSync(join(dir, "remote.db")).includes(Buffer.from(ok.token))).toBe(false);
  expect(d.revoke(ok.device)).toBe(true);
  expect(d.byToken(ok.token)).toBeUndefined();
  expect(d.valid(ok.device)).toBe(false);
});

test("journal: 90 days or 10,000 rows, whichever is less; no message text", () => {
  const j = openDevices(join(dir, "j")), rows = JOURNAL.rows;
  JOURNAL.rows = 5;
  try {
    const now = Date.now();
    j.log("x", "project.list", {}, false, now - JOURNAL.ms - 1);
    j.log("x", "project.list", {}, false, now);
    expect(j.count()).toBe(1); // the old one went
    for (let i = 0; i < 8; i++) j.log("x", "session.send", { session: "s", text: "secret", images: [{ data: "AAAA" }] }, false, now);
    expect(j.count()).toBe(5);
    expect(j.actions(1)[0]!.params).toBe(JSON.stringify({ session: "s" }));
  } finally {
    JOURNAL.rows = rows;
  }
});

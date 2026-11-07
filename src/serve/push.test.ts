import { afterAll, expect, test } from "bun:test";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDevices, type PushSub } from "./devices.ts";
import { encrypt, needsOf, newVapid, PUSH_MS, pusher, sendPush, VAPID_SECRET, vapidKeys } from "./push.ts";
import { secretStore } from "../hostd/settings.ts";
import type { Result } from "../protocol.ts";

const dir = await mkdtemp(join(tmpdir(), "dd-push-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

// A browser's side: its keys, and RFC 8291 decryption of what it receives.
function browser() {
  const ecdh = createECDH("prime256v1"),
    pub = ecdh.generateKeys(),
    auth = randomBytes(16);
  const h = (ikm: Uint8Array, salt: Uint8Array, info: Uint8Array | string, n: number) =>
    Buffer.from(hkdfSync("sha256", ikm, salt, info, n));
  return {
    p256dh: pub.toString("base64url"),
    auth: auth.toString("base64url"),
    decrypt(b: Buffer) {
      const salt = b.subarray(0, 16),
        as = b.subarray(21, 21 + b[20]!),
        ct = b.subarray(21 + b[20]!);
      const ikm = h(ecdh.computeSecret(as), auth, Buffer.concat([Buffer.from("WebPush: info\0"), pub, as]), 32);
      const d = createDecipheriv(
        "aes-128-gcm",
        h(ikm, salt, "Content-Encoding: aes128gcm\0", 16),
        h(ikm, salt, "Content-Encoding: nonce\0", 12),
      );
      d.setAuthTag(ct.subarray(-16));
      const plain = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]);
      expect(plain.at(-1)).toBe(2);
      return plain.subarray(0, -1).toString();
    },
  };
}
const ok = () => Promise.resolve(new Response(null, { status: 201 }));

test("the push holds the count and the phrase, nothing of the task, question or host", async () => {
  const b = browser(),
    v = newVapid();
  const list = {
    items: [
      {
        key: "DD-77",
        title: "Secret plan for acme",
        state: "waiting-human",
        project: "p1",
        asking: { to: "human", question: "Drop the prod DB?" },
      },
      { key: "DD-78", title: "Another title", state: "proposed", project: "p1" },
      { key: "DD-79", title: "Running one", state: "working", project: "p1" },
    ],
    decisions: [{ id: "d1", pending: true, matter: "Which vendor?" }],
    lessons: [],
    admission: {},
    log: [],
    halted: [],
    paused: [],
    configured: {},
  } as unknown as Result<"factory.list">;
  const n = needsOf(list, {
    name: "mac-studio",
    sessions: [{ status: "needs-approval" }, { status: "working" }],
  } as never);
  expect(n).toBe(4);
  let req: { url: string; init: RequestInit } | undefined;
  const sub: PushSub = { device: "d", endpoint: "https://web.push.apple.com/QGx", ...b, lang: "en" };
  await sendPush(sub, n, v, ((url: string, init: RequestInit) => ((req = { url, init }), ok())) as never);
  const text = b.decrypt(Buffer.from(req!.init.body as Uint8Array));
  expect(JSON.parse(text)).toEqual({ n: 4, text: "duckdock: 4 need you" });
  for (const x of ["DD-7", "Secret", "prod", "vendor", "mac-studio", "p1"]) expect(text).not.toContain(x);
  // The VAPID token: the push service's origin and the project's contact, signed by the panel's key.
  const [, jwt, k] = /^vapid t=(\S+), k=(\S+)$/.exec((req!.init.headers as Record<string, string>).Authorization!)!;
  const [head, claims, sig] = jwt!.split(".");
  expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toMatchObject({
    aud: "https://web.push.apple.com",
    sub: "https://github.com/askrubberduck/duckdock",
  });
  const raw = Buffer.from(k!, "base64url");
  const key = createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: raw.subarray(1, 33).toString("base64url"),
      y: raw.subarray(33).toString("base64url"),
    },
    format: "jwk",
  });
  expect(
    verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(sig!, "base64url"),
    ),
  ).toBe(true);
  // ru, and one
  expect(JSON.parse(b.decrypt(encrypt(JSON.stringify({ n: 1 }), b.p256dh, b.auth)))).toEqual({ n: 1 });
  await sendPush(
    { ...sub, lang: "ru" },
    2,
    v,
    ((_: string, init: RequestInit) => ((req = { url: _, init }), ok())) as never,
  );
  expect(JSON.parse(b.decrypt(Buffer.from(req!.init.body as Uint8Array)))).toEqual({
    n: 2,
    text: "duckdock: 2 ждут вас",
  });
});

test("on a rise only, at most one a minute per device; a host's first count is no rise", async () => {
  const subs: PushSub[] = [
    { device: "a", endpoint: "", p256dh: "", auth: "", lang: "en" },
    { device: "b", endpoint: "", p256dh: "", auth: "", lang: "en" },
  ];
  const sent: string[] = [];
  const tick = pusher(
    () => subs,
    (s, n) => (sent.push(`${s.device}:${n}`), ok()),
    () => {},
    () => {},
  );
  const at = (h: Record<string, number>) => new Map(Object.entries(h));
  await tick(at({ mac: 2 }), 0);
  await tick(at({ mac: 2, box: 3 }), 1000); // starts where they are
  expect(sent).toEqual([]);
  await tick(at({ mac: 3 }), 2000); // box kept at 3
  expect(sent).toEqual(["a:6", "b:6"]);
  await tick(at({ mac: 4 }), 2000 + PUSH_MS - 1); // within the minute: due, not sent
  expect(sent.length).toBe(2);
  await tick(at({ mac: 5 }), 2000 + PUSH_MS); // the minute is up: the count as it is now
  expect(sent).toEqual(["a:6", "b:6", "a:8", "b:8"]);
  await tick(at({ mac: 5 }), 2000 + 3 * PUSH_MS); // no rise, none
  await tick(at({ mac: 1 }), 2000 + 4 * PUSH_MS);
  expect(sent.length).toBe(4);
  await tick(at({ mac: 2 }), 2000 + 4 * PUSH_MS + 1); // a rise, nothing to wait for
  expect(sent.slice(4)).toEqual(["a:5", "b:5"]);
  await tick(at({ mac: 3 }), 2000 + 4 * PUSH_MS + 2);
  await tick(at({ mac: 0, box: 0 }), 2000 + 6 * PUSH_MS); // due, but nothing waits by then
  expect(sent.length).toBe(6);
});

test("a revoked or unsubscribed device gets none; a gone subscription is dropped, a failure a log note", async () => {
  const d = openDevices(dir),
    b = browser();
  const pair = () => d.pair(d.issue("phone"), "me@x")!.device;
  const one = pair(),
    two = pair(),
    three = pair();
  for (const device of [one, two, three])
    expect(d.subscribe({ device, endpoint: `https://web.push.apple.com/${device}`, ...b, lang: "en" })).toBe(true);
  expect(d.list().map((x) => x.push)).toEqual([true, true, true]);
  d.revoke(one);
  d.unsubscribe(two);
  expect(d.subscribe({ device: one, endpoint: "https://web.push.apple.com/x", ...b, lang: "en" })).toBe(false); // revoked: no row
  const sent: string[] = [],
    logs: string[] = [];
  let status = 410;
  const tick = pusher(
    d.subs,
    (s) => (sent.push(s.device), Promise.resolve(new Response("nope", { status }))),
    d.unsubscribe,
    (s) => logs.push(s),
  );
  await tick(new Map([["mac", 0]]), 0);
  await tick(new Map([["mac", 1]]), 1);
  expect(sent).toEqual([three]);
  expect(d.subs()).toEqual([]); // 410: gone
  expect(logs[0]).toContain("gone");
  d.subscribe({ device: three, endpoint: "https://web.push.apple.com/y", ...b, lang: "en" });
  status = 500;
  await tick(new Map([["mac", 2]]), 1 + PUSH_MS);
  expect(logs[1]).toContain("500 nope");
  expect(d.subs().length).toBe(1);
  d.close();
});

test("the VAPID pair is a duckdock secret, made once", () => {
  const home = join(dir, "home"),
    v = vapidKeys(home);
  expect(vapidKeys(home)).toEqual(v);
  const s = secretStore(home);
  expect(s.list().map((x) => x.name)).toEqual([VAPID_SECRET]);
  expect(JSON.parse(s.values()[VAPID_SECRET]!)).toEqual(v);
  expect(openDevices(join(dir, "db")).list()).toEqual([]); // nothing of it in remote.db
});

test("a waiting item's question and its chat's approval are one entry", () => {
  const list = {
    items: [{ key: "DD-1", state: "working", project: "p", session: "s1", ask: { id: "q", questions: [], ts: 1 } }],
    decisions: [],
    lessons: [],
    admission: {},
  } as unknown as Result<"factory.list">;
  const h = {
    sessions: [
      { id: "s1", status: "needs-approval" },
      { id: "s2", status: "needs-approval" },
    ],
  } as never;
  expect(needsOf(list, h)).toBe(2); // DD-1, and s2 (a chat of no waiting item)
});

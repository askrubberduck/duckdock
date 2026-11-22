import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto'
// Web Push from serve --remote (DD-53) to the paired devices that subscribed: a contentless push when the Needs you
// count rises. It goes through the browser's push service (Apple's for an iOS Home Screen app), outside the tailnet,
// so it carries the count and a fixed phrase only. Payload encryption RFC 8291 (aes128gcm), sender identity RFC 8292
// (VAPID, its key pair the duckdock secret VAPID_SECRET: hostd's secrets.json on the panel's machine, moved with it).
import { mkdirSync } from 'node:fs'

import type { Client, HostState } from '../client/types.ts'
import { duckdockHome } from '../hostd/db.ts'
import { secretStore } from '../hostd/settings.ts'
import { langOf, tn } from '../i18n/index.ts'
import { needsHuman } from '../protocol.ts'
import type { FactoryCounted } from '../protocol.ts'
import type { PushSub } from './devices.ts'

export const PUSH_MS = 60_000 // at most one push a minute per device
// The browsers' push services; a subscription elsewhere is refused (the panel posts to it).
export const PUSH_HOSTS =
  /^(?:[a-z0-9-]+\.)*(?:push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/
// VAPID's contact claim (Apple requires one): the project's, not the owner's or the node's.
const SUB = 'https://github.com/askrubberduck/duckdock'
const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url')
const hkdf = (ikm: Uint8Array, salt: Uint8Array, info: Uint8Array | string, n: number) =>
  Buffer.from(hkdfSync('sha256', ikm, salt, info, n))

export function newVapid() {
  const jwk = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' })
  return {
    pub: b64u(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')])),
    priv: JSON.stringify(jwk),
  }
}

export const VAPID_SECRET = 'DUCKDOCK_PUSH_VAPID'
const secrets = (home: string) => (mkdirSync(home, { recursive: true, mode: 0o700 }), secretStore(home))
// The panel's VAPID pair ({pub, priv} as JSON), made once.
export const vapidSecret = (home = duckdockHome()) => secrets(home).values()[VAPID_SECRET]
export const keepVapid = (value: string, home = duckdockHome()) => void secrets(home).set({ name: VAPID_SECRET, value })
export const dropVapid = (home = duckdockHome()) => void secrets(home).delete({ name: VAPID_SECRET })
export function vapidKeys(home = duckdockHome()): { pub: string; priv: string } {
  const had = vapidSecret(home)
  if (had) return JSON.parse(had)
  const v = newVapid()
  keepVapid(JSON.stringify(v), home)
  return v
}

// All a push says: the count and the phrase for it.
export const payload = (n: number, lang: string) =>
  JSON.stringify({ n, text: tn('push.needs', n, undefined, langOf(lang)) })

// One aes128gcm record for the subscription's keys (p256dh, auth: base64url).
export function encrypt(plain: string, p256dh: string, auth: string) {
  const ecdh = createECDH('prime256v1'),
    as = ecdh.generateKeys(),
    ua = Buffer.from(p256dh, 'base64url'),
    salt = randomBytes(16)
  const ikm = hkdf(
    ecdh.computeSecret(ua),
    Buffer.from(auth, 'base64url'),
    Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]),
    32,
  )
  const c = createCipheriv(
    'aes-128-gcm',
    hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16),
    hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12),
  )
  const body = Buffer.concat([
    c.update(Buffer.concat([Buffer.from(plain), Buffer.from([2])])),
    c.final(),
    c.getAuthTag(),
  ]) // 2: the last record
  const head = Buffer.alloc(21)
  salt.copy(head)
  head.writeUInt32BE(4096, 16)
  head[20] = as.length
  return Buffer.concat([head, as, body])
}

export function vapidAuth(endpoint: string, v: { pub: string; priv: string }, now = Date.now()) {
  const part = (o: object) => b64u(Buffer.from(JSON.stringify(o)))
  const data = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: SUB })}`
  const sig = sign('sha256', Buffer.from(data), {
    key: createPrivateKey({ key: JSON.parse(v.priv), format: 'jwk' }),
    dsaEncoding: 'ieee-p1363',
  })
  return `vapid t=${data}.${b64u(sig)}, k=${v.pub}`
}

export const sendPush = (s: PushSub, n: number, v: { pub: string; priv: string }, post: typeof fetch = fetch) =>
  post(s.endpoint, {
    method: 'POST',
    headers: {
      Authorization: vapidAuth(s.endpoint, v),
      TTL: '3600',
      Urgency: 'high',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
    },
    body: encrypt(payload(n, s.lang), s.p256dh, s.auth),
    signal: AbortSignal.timeout(10_000),
  })

// A host's share of Needs you, as the app's Factory counts it (factory.tsx's inbox: waiting items, pending decisions,
// proposed lessons, lost admissions), with the gate's proposals and its chats waiting for an approval. A waiting
// item's own chats are that one entry: its question or approval is counted once.
export function needsOf(r: FactoryCounted, h?: HostState) {
  const items = r.items.filter((i) => needsHuman(i) || i.state === 'proposed')
  const theirs = new Set(
    items
      .filter(needsHuman)
      .flatMap((i) => [i.session, i.reviewer])
      .filter(Boolean),
  )
  return (
    items.length
    + r.decisions.filter((d) => d.pending).length
    + r.lessons.length
    + Object.values(r.admission).filter((a) => a.lost).length
    + (h?.sessions.filter((s) => s.status === 'needs-approval' && !theirs.has(s.id)).length ?? 0)
  )
}

// Each connected host's needsOf, of those that answer factory.counts within waitMs: one that hangs is left out this time,
// not waited for (it would hold every other host's push).
export async function needsNow(client: Pick<Client, 'hosts' | 'call'>, waitMs = 30_000) {
  const answered = new Map<string, number>()
  const cap = Bun.sleep(waitMs)
  await Promise.all(
    client
      .hosts()
      .filter((h) => h.connected)
      .map((h) =>
        Promise.race([
          client.call(h.name, 'factory.counts', {}).then(
            (r) => void answered.set(h.name, needsOf(r, h)),
            () => {},
          ),
          cap,
        ]),
      ),
  )
  return new Map(answered) // a late answer lands in the old map, not in this tick's
}

// tick: each host's count that answered this time (one that did not keeps its last). A rise of the total makes every
// subscribed device due; a due device gets the count as it is then, once its minute since the last is up; none while
// it is 0. A host's first count is where it starts, no rise: a panel starting or a host coming back pushes nothing.
// A subscription the push service says is gone (404, 410) is dropped; any other failure is a log note.
export function pusher(
  subs: () => PushSub[],
  send: (s: PushSub, n: number) => Promise<Response>,
  drop: (device: string) => void,
  log: (s: string) => void = console.error,
) {
  const counts = new Map<string, number>(),
    due = new Set<string>(),
    last = new Map<string, number>()
  const total = () => [...counts.values()].reduce((a, b) => a + b, 0)
  return function tick(answered: Map<string, number>, now = Date.now()) {
    for (const [h, n] of answered) if (!counts.has(h)) counts.set(h, n)
    const was = total()
    for (const [h, n] of answered) counts.set(h, n)
    const n = total(),
      list = subs()
    if (n > was) for (const s of list) due.add(s.device)
    return Promise.all(
      list
        .filter((s) => due.has(s.device) && now - (last.get(s.device) ?? -Infinity) >= PUSH_MS)
        .map(async (s) => {
          due.delete(s.device)
          if (!n) return
          last.set(s.device, now)
          try {
            const r = await send(s, n)
            if (r.status === 404 || r.status === 410)
              (drop(s.device),
                log(`serve --remote: push to device ${s.device}: its subscription is gone (${r.status}), dropped`))
            else if (!r.ok)
              log(
                `serve --remote: push to device ${s.device}: ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`,
              )
          } catch (e) {
            log(`serve --remote: push to device ${s.device}: ${String((e as Error)?.message ?? e)}`)
          }
        }),
    )
  }
}

// The service worker (/sw.js): shows the push's phrase, nothing it could not; a tap opens Factory (use-watch.ts: the
// "needs" message to an open page, else /?needs).
export const SW = `self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch {}
  e.waitUntil(self.registration.showNotification(typeof d.text === "string" ? d.text : "duckdock", { tag: "needs", renotify: true, icon: "/icon-192.png" }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    const c = cs[0];
    return c ? c.focus().then(() => c.postMessage("needs")) : self.clients.openWindow("/?needs");
  }));
});
`

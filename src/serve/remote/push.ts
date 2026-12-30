// Web Push from serve --remote (DD-53) to the paired devices that subscribed: what a chat tells the human
// (client/attention.ts), and the Factory's Needs you count when it rises. It goes through the browser's push service
// (Apple's for an iOS Home Screen app), outside duckdock, so its text is encrypted up to the device. The device may
// show it on its lock screen (the human, 2026-12-02). Payload encryption RFC 8291 (aes128gcm), sender identity RFC 8292
// (VAPID, its key pair the duckdock secret VAPID_SECRET: hostd's secrets.json on the panel's machine, moved with it).
import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto'
import { mkdirSync } from 'node:fs'

import {
  type Attention,
  attentionOf,
  callSwitch,
  noteOf,
  noteOfCall,
  switchOf,
  type TermCall,
  unread,
  watchAttention,
  watchCalls,
} from '../../client/attention.ts'
import { lateAsks, needsYou } from '../../client/factory/lane.ts'
import { isShell, shellHost } from '../../client/spaces.ts'
import { type Client, type Key, key } from '../../client/types.ts'
import { secretStore } from '../../hostd/settings/secrets.ts'
import { langOf, tn } from '../../i18n/index.ts'
import { REPO } from '../../lib/product.ts'
import { Duration } from '../../lib/time.ts'
import { duckdockHome } from '../../node/home.ts'
import type { Session } from '../../protocol.ts'
import type { PushSub } from './devices.ts'

export const PUSH_MS = Duration.Minute // at most one push a minute per device
// The browsers' push services; a subscription elsewhere is refused (the panel posts to it).
export const PUSH_HOSTS =
  /^(?:[a-z0-9-]+\.)*(?:push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/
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
export const vapidSecret = (home = duckdockHome()) => secrets(home).value(VAPID_SECRET)
export const keepVapid = (value: string, home = duckdockHome()) => void secrets(home).set({ name: VAPID_SECRET, value })
export const dropVapid = () => void secrets(duckdockHome()).delete({ name: VAPID_SECRET })
export function vapidKeys(home = duckdockHome()): { pub: string; priv: string } {
  const had = vapidSecret(home)
  if (had) return JSON.parse(had)
  const v = newVapid()
  keepVapid(JSON.stringify(v), home)
  return v
}

// tag: a later push of the same tag replaces this one on the device, without a sound unless loud; open: what a tap opens (use-watch.ts).
type Push = { title: string; body: string; tag: string; open: string; loud?: boolean }
const cut = (s: string, n: number) => [...s].slice(0, n).join('') // a record holds 4096 bytes
export function chatPush(host: string, s: Session, kind: Attention, lang: string): Push {
  const { title, body, key } = noteOf(host, s.said ? { ...s, said: cut(s.said, 200) } : s, kind, langOf(lang))
  // an ask stops the chat till the human answers (the human, 2026-12-23)
  return { title, body, tag: key, open: `/?chat=${encodeURIComponent(key)}`, loud: switchOf(kind) === 'approval' }
}
export function callPush(pane: string, x: TermCall, lang: string): Push {
  const { title, body } = noteOfCall(pane, x, langOf(lang))
  return { title, body, tag: pane, open: `/?chat=${encodeURIComponent(pane)}`, loud: callSwitch(x) === 'approval' }
}
export const needsPush = (n: number, lang: string): Push => ({
  title: tn('push.needs', n, undefined, langOf(lang)),
  body: '',
  tag: 'needs',
  open: '/?needs',
})

// One aes128gcm record for the subscription's keys (p256dh, auth: base64url).
function encrypt(plain: string, p256dh: string, auth: string) {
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

function vapidAuth(endpoint: string, v: { pub: string; priv: string }) {
  const part = (o: object) => b64u(Buffer.from(JSON.stringify(o)))
  // sub: VAPID's contact claim (Apple requires one): the project's, not the owner's or the node's.
  const data = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: REPO })}`
  const sig = sign('sha256', Buffer.from(data), {
    key: createPrivateKey({ key: JSON.parse(v.priv), format: 'jwk' }),
    dsaEncoding: 'ieee-p1363',
  })
  return `vapid t=${data}.${b64u(sig)}, k=${v.pub}`
}

export const sendPush = (s: PushSub, p: Push, v: { pub: string; priv: string }, post: typeof fetch = fetch) =>
  post(s.endpoint, {
    method: 'POST',
    headers: {
      Authorization: vapidAuth(s.endpoint, v),
      TTL: '3600',
      Urgency: 'high',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
    },
    body: encrypt(JSON.stringify({ ...p, title: cut(p.title, 200), body: cut(p.body, 300) }), s.p256dh, s.auth),
    signal: AbortSignal.timeout(10_000),
  })

// Each connected host's needsYou (client/factory/lane.ts) but its chats (they push for themselves), of those that answer factory.counts within waitMs: one that hangs is left out this time,
// not waited for (it would hold every other host's push).
// late: filled with each such host's lateAsks.
export async function needsNow(
  client: Pick<Client, 'hosts' | 'call'>,
  waitMs = 30_000,
  late = new Map<string, number>(),
) {
  const answered = new Map<string, number>()
  const cap = Bun.sleep(waitMs)
  await Promise.all(
    client
      .hosts()
      .filter((h) => h.connected)
      .map((h) =>
        Promise.race([
          client
            .call(h.name, 'factory.counts', {})
            .then((r) => (late.set(h.name, lateAsks(r, Date.now())), void answered.set(h.name, needsYou(r))))
            .catch(() => {}), // one of another build may not read either
          cap,
        ]),
      ),
  )
  return new Map(answered) // a late answer lands in the old map, not in this tick's
}

// One push. A subscription the push service says is gone (404, 410) is dropped; any other failure is a log note.
export async function deliver(
  s: PushSub,
  send: () => Promise<Response>,
  drop: (device: string) => void,
  log: (s: string) => void = console.error,
) {
  try {
    const r = await send()
    if (r.status === 404 || r.status === 410)
      (drop(s.device),
        log(`serve --remote: push to device ${s.device}: its subscription is gone (${r.status}), dropped`))
    else if (!r.ok)
      log(`serve --remote: push to device ${s.device}: ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`)
  } catch (e) {
    log(`serve --remote: push to device ${s.device}: ${String((e as Error)?.message ?? e)}`)
  }
}

// tick: each host's count that answered this time (one that did not keeps its last). A rise of the total makes every
// subscribed device due; a due device gets the count as it is then, once its minute since the last is up; none while
// it is 0. A host's first count is where it starts, no rise: a panel starting or a host coming back pushes nothing.
// mute: the human is at a computer: due, sent later. late: the questions unanswered for a day, whose rise is due too.
export function pusher(
  subs: () => PushSub[],
  send: (s: PushSub, n: number) => Promise<Response>,
  drop: (device: string) => void,
  log: (s: string) => void = console.error,
) {
  const counts = new Map<string, number>(),
    lates = new Map<string, number>(),
    due = new Set<string>(),
    last = new Map<string, number>()
  const total = () => [...counts.values()].reduce((a, b) => a + b, 0)
  return function tick(
    answered: Map<string, number>,
    now = Date.now(),
    mute = false,
    late: ReadonlyMap<string, number> = new Map(),
  ) {
    const again = [...late].some(([h, n]) => n > (lates.get(h) ?? n))
    for (const [h, n] of late) lates.set(h, n)
    for (const [h, n] of answered) if (!counts.has(h)) counts.set(h, n)
    const was = total()
    for (const [h, n] of answered) counts.set(h, n)
    const n = total(),
      list = subs()
    if (n > was || again) for (const s of list) due.add(s.device)
    if (mute) return Promise.resolve()
    return Promise.all(
      list
        .filter((s) => due.has(s.device) && now - (last.get(s.device) ?? -Infinity) >= PUSH_MS)
        .map(async (s) => {
          due.delete(s.device)
          if (!n) return
          last.set(s.device, now)
          await deliver(s, () => send(s, n), drop, log)
        }),
    )
  }
}

// A client or hostd that comes back says again that the human is here: gone for less is not away.
export const SETTLE_MS = 5000
// What the chats and the terminals tell, to each device: at once, or held while the human is at a computer (host.here) or has the
// device's page open. A held chat goes at a flush once that ends (remote/remote.ts, each 10 s), with what it waits for then; none if it was read meanwhile.
export function chatPushes({
  client,
  subs,
  pageOn,
  termOn,
  seen,
  send,
}: {
  client: Pick<Client, 'hosts' | 'on' | 'call'>
  subs: () => PushSub[]
  pageOn: (device: string) => boolean
  termOn: (device: string) => boolean // terminals are allowed there
  seen: (k: Key) => number | undefined // a chat's, or a terminal's by its pane
  send: (s: PushSub, p: Push) => void
}) {
  const here = new Map<string, boolean>(), // by host
    held = new Map<string, Set<Key>>() // by device
  let left = -Infinity // when a host last stopped saying so
  const away = () => ![...here.values()].includes(true) && Date.now() - left >= SETTLE_MS
  const wants = (sub: PushSub, kind: Attention) => !!sub[switchOf(kind)]
  const flush = () => {
    if (!held.size || !away()) return
    for (const sub of subs()) {
      const chats = held.get(sub.device)
      if (!chats || pageOn(sub.device)) continue
      held.delete(sub.device)
      for (const h of client.hosts())
        for (const s of h.sessions) {
          const k = key(h.name, s.id),
            kind = chats.has(k) && attentionOf(s)
          if (!kind || !wants(sub, kind) || (switchOf(kind) !== 'approval' && !unread(s, seen(k)))) continue
          send(sub, chatPush(h.name, s, kind, sub.lang))
        }
      // read again: one that ended meanwhile said nothing of it
      for (const pane of chats)
        if (isShell(pane) && termOn(sub.device))
          void calls.again(shellHost(pane)).then(() => {
            const x = calls.last.get(pane)
            if (x && sub[callSwitch(x)] && (x.row.call?.at ?? 0) > (seen(pane) ?? 0))
              send(sub, callPush(pane, x, sub.lang))
          })
    }
  }
  const set = (host: string, on: boolean) => {
    if (here.get(host) && !on) left = Date.now()
    here.set(host, on)
  }
  const ask = (host: string) =>
    client.call(host, 'host.here', { on: false }).then(
      (r) => set(host, r.here),
      () => set(host, false),
    )
  for (const h of client.hosts()) if (h.connected) void ask(h.name)
  const keep = (sub: PushSub, k: Key) => held.set(sub.device, (held.get(sub.device) ?? new Set()).add(k))
  const calls = watchCalls(
    client,
    async (host) => (await client.call(host, 'host.terms', {})).terms,
    (pane, x) => {
      for (const sub of subs()) {
        if (!sub[callSwitch(x)] || !termOn(sub.device)) continue
        if (away() && !pageOn(sub.device)) send(sub, callPush(pane, x, sub.lang))
        else keep(sub, pane)
      }
    },
  )
  const offs = [
    calls.off,
    client.on((u) => {
      if (u.type === 'here') set(u.host, u.here)
      else if (u.type === 'hosts' && !u.change) {
        const up = client.hosts().filter((h) => h.connected)
        for (const name of here.keys()) if (!up.some((h) => h.name === name)) set(name, false)
        for (const h of up) if (h.name === u.host) void ask(h.name)
      }
    }),
    watchAttention(client, (host, s, kind) => {
      if (kind === 'message') return // another chat's, that waits for Deliver: no push
      for (const sub of subs()) {
        if (!wants(sub, kind)) continue
        if (away() && !pageOn(sub.device)) send(sub, chatPush(host, s, kind, sub.lang))
        else keep(sub, key(host, s.id))
      }
    }),
  ]
  return { away, flush, off: () => offs.forEach((off) => off()) }
}

// The service worker (/sw.js): shows the push; a tap hands its open to an open page, else opens it (use-watch.ts).
export const SW = `self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch {}
  e.waitUntil(self.registration.showNotification(d.title || "duckdock", { body: d.body || "", tag: d.tag || "duckdock", data: d.open || "/", renotify: !!d.loud, icon: "/icon-192.png" }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    const c = cs[0];
    return c ? c.focus().then(() => c.postMessage(e.notification.data)) : self.clients.openWindow(e.notification.data);
  }));
});
`

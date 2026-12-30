// The client's choices that serve's schemas check too (schema/serve.ts, schema/client.ts): their values alone, no words.
// Settings › General's in prefs.json (client/prefs.ts reads them); client/look.ts has their labels.
// lang auto: the system's (the browser's, the TUI's locale env). openLinks: asked each time, the system browser, or
// through the link's host. A browser profile through the host: one-time, per host, or one shared by every host.
export type PrefLang = 'auto' | 'en' | 'ru'
export const PREF_LANGS: PrefLang[] = ['auto', 'en', 'ru']
export type OpenLinks = 'ask' | 'system' | 'host'
export const OPEN_LINKS: OpenLinks[] = ['ask', 'system', 'host']
export type BrowserProfile = 'once' | 'host' | 'shared'
export const BROWSER_PROFILES: BrowserProfile[] = ['once', 'host', 'shared']
// remotePort's range; 0, the system's pick, only by hand (tests): remote.addr takes panelPortOk's (lib/https-origin.ts).
export const remotePortOk = (v: unknown): v is number => Number.isInteger(v) && Number(v) >= 0 && Number(v) <= 65535
// host ("remoteHost"): the address a router forwards the UDP port from, for a direct device outside its networks.
export const remoteHostOk = (v: string) =>
  /^\d{1,3}(\.\d{1,3}){3}$/.test(v)
    ? v.split('.').every((n) => Number(n) <= 255)
    : /^[0-9a-f:]+$/i.test(v) && URL.canParse(`http://[${v}]`)
// How phones reach the panel (client/prefs.ts readRemote).
export const WAYS = ['proxy', 'rtc'] as const
export type WayId = (typeof WAYS)[number]
// The letters of a device's pairing code (serve/remote/devices.ts): no 0/O, 1/I/L.
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
// The loadout's slots at most (client/agents/models.ts).
export const MAX_SLOTS = 8
// Prepare server's steps (client/hosts/prep.ts).
export const PREP_STEPS = ['pkg', 'user', 'sudo', 'tailscale'] as const

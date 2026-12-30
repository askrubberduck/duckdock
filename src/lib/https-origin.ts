// The page address a browser sends as its Origin: https, lowercase, without a path (a slash at the end is let). One rule
// for the app's and the TUI's fields and for serve's schema. Zod-free: the app bundles it.
export const isHttpsOrigin = (v: string) =>
  v.startsWith('https://')
  && URL.canParse(v)
  && new URL(v).origin === v.replace(/\/$/, '')
  && /^([a-z0-9.-]+|\[[0-9a-f:.]+\])$/.test(new URL(v).hostname)
// The human's own meeting service: its name goes into the pairing QR (serve/remote/rtc-wire.ts writeInvite).
export const isRelayOrigin = (v: string) => isHttpsOrigin(v) && /^[a-z0-9.:-]{1,60}$/.test(new URL(v).host)
// The port the proxy leads to, and direct access's: not one that needs root, as the panel could not listen on it.
export const panelPortOk = (n: unknown) => Number.isInteger(n) && Number(n) >= 1024 && Number(n) <= 65535
export const bareHost = (origin: string) => origin.replace(/^https:\/\//, '')

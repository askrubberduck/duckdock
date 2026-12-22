// The page address a browser sends as its Origin: https, lowercase, without a path (a slash at the end is let). One rule
// for the app's and the TUI's fields and for serve's schema. Zod-free: the app bundles it.
export const isHttpsOrigin = (v: string) =>
  v.startsWith('https://')
  && URL.canParse(v)
  && new URL(v).origin === v.replace(/\/$/, '')
  && /^([a-z0-9.-]+|\[[0-9a-f:.]+\])$/.test(new URL(v).hostname)

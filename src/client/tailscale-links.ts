// Tailscale's pages that serve and both frontends name: the admin console's machines (approve a node) and DNS (turn on
// HTTPS). No zod, node or i18n: serve's panel binary and the app bundle both take it.
export const TAILNET_ADMIN = 'https://login.tailscale.com/admin/machines'
export const TAILNET_DNS = 'https://login.tailscale.com/admin/dns'
// A node's sign-in link that a frontend may show as a QR or a link: Tailscale's own login site over https. Another
// (a custom login server's) still comes in the status (serve-schema.ts), and look.ts notServing offers no act for it.
export const tailscaleLogin = (v: unknown): v is string =>
  typeof v === 'string' && URL.canParse(v) && new URL(v).origin === 'https://login.tailscale.com'

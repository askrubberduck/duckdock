// What makes the web app a page of its own, installable and locked to its origin: the panel's (remote/remote.ts) and the static
// one a device connects from directly (scripts/page.ts).
import icon180 from '../../assets/icon-180.png' with { type: 'file' }
import icon192 from '../../assets/icon-192.png' with { type: 'file' }
import icon512 from '../../assets/icon-512.png' with { type: 'file' }

// The CSP: nothing but this origin, the page's inline scripts by hash (index.html's theme one). origin: whose WebSocket
// it opens; wss: any, for the static page, as a meeting service may be the human's own. A CSP does not stop WebRTC, so
// this lets a script send nowhere it could not already.
export function csp(origin: string | undefined, html = '') {
  const hashes = [...new Set(Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), (m) => m[1]!))].map(
    (s) => `'sha256-${new Bun.CryptoHasher('sha256').update(s).digest('base64')}'`,
  )
  const ws = origin ? ` ${origin.replace(/^https:/, 'wss:')}` : ''
  return (
    `default-src 'self'; script-src 'self'${hashes.map((h) => ` ${h}`).join('')}; style-src 'self' 'unsafe-inline' blob:; img-src 'self' data: blob:; font-src 'self' data: blob:; `
    + `connect-src 'self'${ws}; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
  )
}
// The frame of an HTML file shown whole on a paired device (app/screen/viewer.tsx): a page of its own, as srcdoc and blob: inherit
// the app's CSP, which runs no script of the file. It holds what the app sends it. Its origin is opaque by the CSP and
// by the frame's sandbox; without either it takes nothing, since this origin holds the device's token.
export const FRAME_CSP = "sandbox allow-scripts; frame-ancestors 'self'"
export const FRAME = `<!doctype html>
<script>
  if (self.origin === "null") {
    addEventListener("message", (e) => {
      if (e.source !== parent) return
      document.open()
      document.write(e.data)
      document.close()
    })
    parent.postMessage("ready", "*")
  }
</script>
`
// Installable (DD-50): standalone, its icons served below; iOS reads the apple-touch-icon and the meta index.html gets.
export const ICONS: Record<string, string> = {
  '/icon-180.png': icon180,
  '/icon-192.png': icon192,
  '/icon-512.png': icon512,
}
export const manifest = (start?: string) =>
  JSON.stringify({
    id: '/',
    name: 'duckdock',
    short_name: 'duckdock',
    start_url: start, // absent: the page as it was added, its #p= invite with it
    scope: '/',
    display: 'standalone',
    background_color: '#1C1C1E',
    theme_color: '#000000',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  })
export const MANIFEST = manifest('/')
export const HEAD =
  '<link rel="manifest" href="/manifest.webmanifest" />\n<link rel="apple-touch-icon" href="/icon-180.png?v=2" />\n<meta name="apple-mobile-web-app-capable" content="yes" />\n<meta name="mobile-web-app-capable" content="yes" />\n<meta name="theme-color" content="#1c1c1e" />\n<meta name="apple-mobile-web-app-title" content="duckdock" />\n'

// dist/app (bun run app:build) and the app of each release still supported -> dist/page, the static page that connects to a
// machine directly (src/app/direct.tsx): each app under /v/<version>/, the newest at / too. Usage: bun scripts/page.ts
// [<version>=<its dist/app>…]
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import pkg from '../package.json'
import { FRAME_PATH } from '../src/client/html-page.ts'
import { csp, FRAME, FRAME_CSP, HEAD, ICONS, manifest } from '../src/serve/page.ts'
import { SW } from '../src/serve/remote/push.ts'

const root = join(import.meta.dir, '..'),
  out = join(root, 'dist/page')
const apps = new Map(process.argv.slice(2).map((a) => a.split('=') as [string, string]))
if (!apps.has(pkg.version)) apps.set(pkg.version, join(root, 'dist/app')) // a release's own build wins
const versions = [...apps.keys()].sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
if (versions.some((v) => !/^\d+\.\d+\.\d+$/.test(v))) throw new Error(`not versions: ${versions.join(' ')}`)

rmSync(out, { recursive: true, force: true })
let html = ''
for (const v of versions) {
  const dir = join(out, 'v', v)
  mkdirSync(join(out, 'v'), { recursive: true })
  cpSync(apps.get(v)!, dir, { recursive: true })
  const page = readFileSync(join(dir, 'index.html'), 'utf8')
    .replaceAll('"./', `"/v/${v}/`)
    .replace('</head>', `<meta name="duckdock-direct" />\n${HEAD}</head>`)
  writeFileSync(join(dir, 'index.html'), page)
  if (v === versions[0]) writeFileSync(join(out, 'index.html'), page)
  html += page
}
writeFileSync(join(out, 'versions.json'), JSON.stringify(versions))
writeFileSync(join(out, 'manifest.webmanifest'), manifest())
writeFileSync(join(out, `${FRAME_PATH}.html`), FRAME) // Pages serves it without .html
for (const [name, file] of Object.entries(ICONS)) cpSync(file, join(out, name))
// A page of a release no longer here goes to the newest one.
writeFileSync(join(out, '404.html'), '<!doctype html><meta http-equiv="refresh" content="0;url=/" />')
// The page opens without the site too: files named by their content from the cache, the rest from it when offline.
// Versions gone from the list leave the cache.
writeFileSync(
  join(out, 'sw.js'),
  `${SW}
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  const fresh = (c) => fetch(e.request).then((r) => { if (r.status >= 500) throw r; if (r.ok) c.put(u.pathname, r.clone()); return r; });
  if (/^\\/v\\/[^/]+\\/./.test(u.pathname))
    e.respondWith(caches.open("app").then((c) => c.match(u.pathname).then((r) => r || fresh(c))));
  else if (e.request.mode === "navigate" || u.pathname === "/versions.json")
    e.respondWith(caches.open("app").then((c) => fresh(c).catch(() => c.match(u.pathname).then((r) => r || Response.error()))));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(Promise.all([caches.open("app"), fetch("/versions.json").then((r) => r.json())]).then(([c, vs]) =>
    c.keys().then((ks) => Promise.all(ks.map((k) => {
      const v = /\\/v\\/([^/]+)\\//.exec(k.url);
      return v && !vs.includes(v[1]) && c.delete(k);
    }))), () => {}));
});
// ${versions.join(' ')}
`,
)
const policy = `Content-Security-Policy: ${csp('wss:', html)}`
if (policy.length > 1900)
  throw new Error('the CSP is too long: Cloudflare Pages drops a header line over 2,000 characters')
// The frame's CSP after "!", which drops the one from /*: Pages joins the two otherwise.
writeFileSync(
  join(out, '_headers'),
  `/*
  ${policy}
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Strict-Transport-Security: max-age=31536000
${FRAME_PATH}
  ! Content-Security-Policy
  Content-Security-Policy: ${FRAME_CSP}
`,
)
console.log(`${out}: ${versions.join(', ')}`)

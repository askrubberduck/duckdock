// An HTML file shown whole, with the files of its folder. serve gives them at a URL (serve/html-page.ts); a paired
// device reaches no such URL, so it puts them into the page (wholeHtml). Both read through readBeside. The page's
// scripts are untrusted and see all that it returns. Shared with the app bundle: no zod, no node.
import { byteType, type FileContent } from '../protocol.ts'

// read: a file whole, as bytes (workspace.read, with its guard of duckdock's own files).
type ReadBytes = (path: string) => Promise<FileContent>
// path: the file's folder as its path names it; real: the same with links resolved, for a file outside the workspace.
export type Folder = { path: string; real?: string }

const dir = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)
export const folderOf = (path: string, f: FileContent): Folder => ({
  path: dir(path),
  ...(f.real && { real: dir(f.real) }),
})

// The page of the frame that shows a wholeHtml (serve/page.ts FRAME).
export const FRAME_PATH = '/frame'

// A file of the folder, base64; at: its path there, as a URL has it. None: it cannot be read, or its path has a dot file
// (.env, .git) or leaves the folder.
export async function readBeside(read: ReadBytes, { path, real }: Folder, at: string) {
  let names: string[]
  try {
    names = at.split('/').map(decodeURIComponent)
  } catch {
    return
  }
  if (names.some((n) => !n || n.startsWith('.') || /[/\\\0]/.test(n))) return
  const f = await read(path + names.join('/')).catch(() => null)
  return real && !f?.real?.startsWith(real) ? undefined : f?.data
}

const ROOT = 'http://folder.invalid/' // stands for the folder, to resolve a relative address
const utf8 = (data: string) => new TextDecoder().decode(Uint8Array.fromBase64(data))
const dataUrl = (type: string, data: string) => `data:${type};base64,${data}`

// The HTML with its stylesheets, scripts and images as data: URLs. Any other address stays as it is.
export async function wholeHtml(read: ReadBytes, path: string): Promise<string> {
  const f = await read(path)
  if (f.data === undefined) throw new Error(`file too large: ${path}`)
  const folder = folderOf(path, f)
  // ref, an address in the file at `from`, as a data: URL; none: not a file of the folder
  async function inline(ref: string, from: string, type?: string): Promise<string | undefined> {
    if (ref.startsWith('#') || !URL.canParse(ref, from)) return
    const at = new URL(ref, from)
    if (!at.href.startsWith(ROOT)) return
    const data = await readBeside(read, folder, at.pathname.slice(1))
    if (data === undefined) return
    if (type !== 'text/css') return dataUrl(type ?? byteType(at.pathname) ?? 'application/octet-stream', data)
    const css = new TextEncoder().encode(await inlineCss(utf8(data), at.href))
    return dataUrl('text/css;charset=utf-8', css.toBase64())
  }
  async function inlineCss(css: string, from: string) {
    const re = /url\(\s*(["']?)([^"')]+)\1\s*\)/g
    const urls = await Promise.all(Array.from(css.matchAll(re), (m) => inline(m[2]!.trim(), from)))
    let i = 0
    return css.replace(re, (was) => {
      const url = urls[i++]
      return url ? `url("${url}")` : was
    })
  }
  const doc = new DOMParser().parseFromString(utf8(f.data), 'text/html')
  const attr = (query: string, name: string, type?: string) =>
    Array.from(doc.querySelectorAll(query), async (el) => {
      const url = await inline(el.getAttribute(name)!, ROOT, type)
      if (url) el.setAttribute(name, url)
    })
  await Promise.all([
    ...attr('link[rel~="stylesheet" i][href]', 'href', 'text/css'),
    ...attr('script[src]', 'src', 'text/javascript;charset=utf-8'),
    ...attr('img[src]', 'src'),
    ...Array.from(doc.querySelectorAll('style'), async (el) => {
      el.textContent = await inlineCss(el.textContent, ROOT)
    }),
    ...Array.from(doc.querySelectorAll('[style*="url("]'), async (el) =>
      el.setAttribute('style', await inlineCss(el.getAttribute('style')!, ROOT)),
    ),
  ])
  return (doc.compatMode === 'BackCompat' ? '' : '<!doctype html>') + doc.documentElement.outerHTML
}

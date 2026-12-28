// An HTML file shown whole, with its scripts, styles and images: serve gives it and the files of its folder at a URL of
// its own, for the app's frame and for the browser. The file is the agent's, so untrusted: the human asks for each page
// (html.open), and the CSP's sandbox gives it an opaque origin, in the browser too.
import { posix } from 'node:path'

import { type Folder, folderOf, readBeside } from '../client/html-page.ts'
import type { FileContent, WorkspaceId } from '../protocol.ts'

type File = { host: string; ws: WorkspaceId; path: string }
type Page = Omit<File, 'path'> & { folder: Folder }

const HEADERS = {
  'Content-Security-Policy': 'sandbox allow-scripts',
  'Access-Control-Allow-Origin': '*', // an opaque origin gets its own fonts and modules only so
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer', // its URL is the key to the folder
  'X-Content-Type-Options': 'nosniff',
}
const PREFIX = '/html/'

// read: a file whole, as bytes (workspace.read, with its guard of duckdock's own files).
export function createHtmlPages(read: (f: File) => Promise<FileContent>) {
  // A page lives as long as serve: one open in the browser outlives the app's window.
  const pages = new Map<string, Page>()
  const none = () => new Response('not found', { status: 404, headers: HEADERS })

  async function answer(rest: string): Promise<Response> {
    const cut = rest.indexOf('/'),
      at = rest.slice(cut + 1),
      page = pages.get(rest.slice(0, cut))
    if (!page) return none()
    const { host, ws, folder } = page
    const data = await readBeside((path) => read({ host, ws, path }), folder, at)
    if (data === undefined) return none()
    return new Response(Buffer.from(data, 'base64'), {
      headers: { ...HEADERS, 'Content-Type': Bun.file(at).type },
    })
  }

  return {
    // The path of the file's page; throws when the file cannot be read whole.
    async open({ host, ws, path }: File): Promise<string> {
      const f = await read({ host, ws, path })
      if (f.data === undefined) throw new Error(`file too large: ${path}`)
      const token = crypto.randomUUID()
      pages.set(token, { host, ws, folder: folderOf(path, f) })
      return `${PREFIX}${token}/${encodeURIComponent(posix.basename(path))}`
    },
    // The answer to a request for a page or a file beside it; undefined: not one of these.
    serve(req: Request): Promise<Response> | undefined {
      const { pathname } = new URL(req.url)
      return pathname.startsWith(PREFIX) ? answer(pathname.slice(PREFIX.length)) : undefined
    },
  }
}

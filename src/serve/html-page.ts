// An HTML file shown whole, with its scripts, styles and images: serve gives it and the files of its folder at a URL of
// its own, for the app's frame and for the browser. The file is the agent's, so untrusted: the human asks for each page
// (html.open), and the CSP's sandbox gives it an opaque origin, in the browser too.
import { posix } from 'node:path'

import { inside } from '../hostd/path.ts'
import type { FileContent, WorkspaceId } from '../protocol.ts'

type File = { host: string; ws: WorkspaceId; path: string }
// folder: the file's own, as its path names it; real: the same with links resolved, for a file outside the workspace.
type Page = Omit<File, 'path'> & { folder: string; real?: string }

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
    let token: string | undefined, names: string[]
    try {
      ;[token, ...names] = rest.split('/').map(decodeURIComponent)
    } catch {
      return none()
    }
    const page = pages.get(token ?? '')
    // a dot file (.env, .git) never goes out, nor a path that leaves the folder
    if (!page || !names.length || names.some((n) => !n || n.startsWith('.') || /[/\\\0]/.test(n))) return none()
    const { host, ws, folder, real } = page
    const f = await read({ host, ws, path: posix.join(folder, ...names) }).catch(() => null)
    if (f?.data === undefined || (real && !(f.real && inside(real, f.real)))) return none()
    return new Response(Buffer.from(f.data, 'base64'), {
      headers: { ...HEADERS, 'Content-Type': Bun.file(names.at(-1)!).type },
    })
  }

  return {
    // The path of the file's page; throws when the file cannot be read whole.
    async open({ host, ws, path }: File): Promise<string> {
      const f = await read({ host, ws, path })
      if (f.data === undefined) throw new Error(`file too large: ${path}`)
      const token = crypto.randomUUID()
      pages.set(token, { host, ws, folder: posix.dirname(path), ...(f.real && { real: posix.dirname(f.real) }) })
      return `${PREFIX}${token}/${encodeURIComponent(posix.basename(path))}`
    },
    // The answer to a request for a page or a file beside it; undefined: not one of these.
    serve(req: Request): Promise<Response> | undefined {
      const { pathname } = new URL(req.url)
      return pathname.startsWith(PREFIX) ? answer(pathname.slice(PREFIX.length)) : undefined
    },
  }
}

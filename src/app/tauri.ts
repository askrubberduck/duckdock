// The desktop shell (Tauri); absent in a browser (dev), where its calls do nothing.
import { notify } from '../client/notices.ts'
import { t } from '../i18n/index.ts'

const g = globalThis as {
  __TAURI_INTERNALS__?: { invoke: <T = unknown>(cmd: string, args?: unknown) => Promise<T> }
  location?: { protocol: string }
  document?: { querySelector(s: string): unknown }
}
export const tauri = g.__TAURI_INTERNALS__
export const macClipboard = tauri
  ? {
      read: () => tauri.invoke<[marker: string | null, names: string[], change: number]>('clipboard_kind'),
      write: (text: string, marker: string, images: [mime: string, data: string][]) =>
        tauri.invoke('clipboard_write', { text, marker, images }),
    }
  : undefined
// The static page (scripts/page.ts, app.duckdock.dev), which connects to a machine directly (direct.tsx).
export const isDirect = !tauri && !!g.document?.querySelector('meta[name="duckdock-direct"]')
// Served to a paired device, by serve --remote (https at the human's own address) or as the static page; the webview and dev
// pages are not. Read at render time (a live binding): phone.test renders the remote surface by asRemote.
export let isRemote = isDirect || (!tauri && g.location?.protocol === 'https:')
export const asRemote = (on: boolean) => void (isRemote = on)
// A shell call whose failure nobody needs to hear of: a desktop notification, the Dock badge.
export const invoke = (cmd: string, args: unknown) => void tauri?.invoke(cmd, args).catch(() => {})

export async function endpoint(): Promise<{ port: number; token: string }> {
  if (tauri) {
    const r = await tauri.invoke('endpoint')
    return typeof r === 'string' ? JSON.parse(r) : (r as { port: number; token: string })
  }
  const q = new URLSearchParams(location.search) // dev: http://localhost:5199/?port=&token=
  return { port: Number(q.get('port')), token: q.get('token') ?? '' }
}

// The toast names what was copied when it fits on a line (a path, an id), not a whole message. A text still to come
// (a forward's link) is written as a ClipboardItem in the click's gesture: WebKit refuses a write after an await.
export const copy = (text: string | Promise<string>) =>
  (typeof text === 'string'
    ? navigator.clipboard.writeText(text).then(() => text)
    : navigator.clipboard
        .write([new ClipboardItem({ 'text/plain': text.then((s) => new Blob([s], { type: 'text/plain' })) })])
        .then(() => text)
  ).then(
    (s) => void notify(/^[^\n]{1,80}$/.test(s) ? t('toast.copied', { text: s }) : t('chat.copied'), 'ok'),
    (e) => void notify(e),
  )

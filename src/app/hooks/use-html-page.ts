import { useEffect, useState } from 'react'

// An HTML file's page from serve (serve/html-page.ts), with its scripts and the files of its folder: whether the tab
// shows it in place of the safe preview, and its way to the browser.
import { notify } from '../../client/notices.ts'
import type { WorkspaceId } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { prefs } from '../prefs.ts'

export type HtmlClient = Pick<WsClient, 'openHtml' | 'openUrl'>

// on: an HTML file whose tab shows, in an app that has serve on its own machine.
export function useHtmlPage(client: HtmlClient, host: string, ws: WorkspaceId, path: string, on: boolean) {
  const [own, setOwn] = useState<boolean>() // the tab's choice; none: the setting
  const [url, setUrl] = useState<string>()
  const full = own ?? prefs().htmlFull
  const open = () => client.openHtml(host, ws, path).then((r) => (setUrl(r.url), r.url))
  useEffect(() => {
    if (!on || !full || url) return
    open().catch((e: unknown) => (setOwn(false), notify(e)))
  }, [on, full, url])
  return {
    full,
    url,
    toggle: () => setOwn(!full),
    browse: () => void (url ? Promise.resolve(url) : open()).then((u) => client.openUrl(u)).catch(notify),
  }
}

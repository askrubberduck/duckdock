// An HTML file whole, with its scripts and the files of its folder: whether the tab shows it in place of the safe
// preview, and its way to the browser.
import { useEffect, useState } from 'react'

import { wholeHtml } from '../../client/html-page.ts'
import { notify } from '../../client/notices.ts'
import type { Client } from '../../client/types.ts'
import type { WorkspaceId } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { prefs } from '../prefs.ts'
import { isRemote } from '../tauri.ts'

export type HtmlClient = Pick<WsClient, 'openHtml' | 'openUrl'>
// url: serve's page (serve/html-page.ts); html: the text with its files in it, on a paired device, which has no such page.
export type HtmlPage = { url: string; html?: undefined } | { html: string; url?: undefined }

// on: an HTML file whose tab shows. text: the file as read; none yet: nothing to load.
export function useHtmlPage(
  client: HtmlClient & Pick<Client, 'call'>,
  host: string,
  ws: WorkspaceId,
  path: string,
  on: boolean,
  text: string | null | undefined,
) {
  const [own, setOwn] = useState<boolean>() // the tab's choice; none: the setting
  const [got, setGot] = useState<{ page: HtmlPage; text: string }>()
  const full = own ?? prefs().htmlFull
  const load = async (): Promise<HtmlPage> =>
    isRemote
      ? { html: await wholeHtml((p) => client.call(host, 'workspace.read', { id: ws, path: p, as: 'bytes' }), path) }
      : { url: (await client.openHtml(host, ws, path)).url }
  useEffect(() => {
    // a changed file needs a new html; serve's url gives the new one itself
    if (!on || !full || text == null || (got && (got.page.url || got.text === text))) return
    let live = true
    load().then(
      (page) => live && setGot({ page, text }),
      (e: unknown) => live && (setOwn(false), notify(e)),
    )
    return () => void (live = false)
  }, [on, full, text])
  return {
    full,
    page: got?.page,
    toggle: () => (setOwn(!full), setGot(undefined)), // on again reads the files beside it anew
    browse: () =>
      void client
        .openHtml(host, ws, path)
        .then((r) => client.openUrl(r.url))
        .catch(notify),
  }
}

import { useEffect, useRef, useState, type RefObject } from 'react'

import type { TextBox } from '../chip-text.tsx'
import { links } from '../markdown.tsx'
import { sysOpen } from '../menus/overlays.tsx'
import { type Client, type Overlay, run, linkVia } from '../modals.tsx'
import { openLinks } from '../models.tsx'
import { focusComposer } from '../phone.tsx'
// Links App opens: by Settings › Open links, else asked; the asks wait in turn, a login's close with its pty.
import type { WsRow } from './use-workspace.ts'

export function useLinkAsks({
  client,
  view,
  overlay,
  input,
  composing,
  wsRow,
}: {
  client: Client
  view: string
  overlay: Overlay | null
  input: RefObject<TextBox | null>
  composing: boolean
  wsRow: WsRow | undefined
}) {
  // A link, as Settings › Open links says, else asked. host: the one it can go through (a chat's link: the open
  // workspace's); pty: a login's, through its own tunnel.
  function openLink(url: string, host?: string, pty?: number) {
    const via = linkVia(host),
      m = openLinks()
    if (m === 'host' && via) void run(client.openUrl(url, { host: via, pty }))
    else if (m !== 'ask') sysOpen(client, url)
    else setAsks((a) => [...a, { url, host: via, pty }])
  }
  links.open = (url, host = wsRow?.host.name) => void openLink(url, host) // no host given: the workspace's (its PR)
  const openRef = useRef(openLink)
  openRef.current = openLink
  // Asks wait in turn on top of whatever is open; a login's go with it.
  const [asks, setAsks] = useState<{ url: string; host?: string; pty?: number }[]>([])
  // The last ask closed and nothing took the focus back (a clicked link is gone from it): the composer, as after a dialog.
  useEffect(
    () =>
      void (
        !asks.length
        && document.activeElement === document.body
        && view === 'chat'
        && !overlay
        && focusComposer(input.current, composing)
      ),
    [asks.length],
  )
  useEffect(() => {
    const off = client.on((u) => {
      if (u.type === 'openAsk') openRef.current(u.url, u.host, u.pty)
      if (u.type === 'ptyExit') setAsks((a) => a.filter((x) => x.pty !== u.pty))
    })
    return () => void off()
  }, [])
  return { asks, setAsks }
}

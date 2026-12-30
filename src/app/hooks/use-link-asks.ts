import { useEffect, useRef, useState, type RefObject } from 'react'

import { linkWay } from '../../client/links.ts'
import { run } from '../../client/notices.ts'
import { openGitLinks, openLinks } from '../agents/models.tsx'
import type { WsClient } from '../app-types.ts'
import type { TextBox } from '../chat/chip-text.tsx'
import { links } from '../chat/markdown.tsx'
import { linkVia } from '../dialogs/open-ask.tsx'
import { sysOpen } from '../layout/overlays.tsx'
import type { Overlay } from '../overlay.ts'
import { focusComposer } from '../phone/phone.tsx'
// Links App opens: by Settings › Links, else asked; the asks wait in turn, a login's close with its pty.

export function useLinkAsks({
  client,
  view,
  overlay,
  input,
  composing,
}: {
  client: WsClient
  view: string
  overlay: Overlay | null
  input: RefObject<TextBox | null>
  composing: boolean
}) {
  // A link, as its setting says (Settings › Links, a git or ticket link's own), else asked. host: the one it can
  // go through (none: an app link); pty: a login's, through its own tunnel.
  function openLink(url: string, host?: string, pty?: number, m = openLinks()) {
    const via = linkVia(host)
    if (m === 'host' && via) void run(client.openUrl(url, { host: via, pty }))
    else if (m !== 'ask') sysOpen(client, url, via)
    else setAsks((a) => [...a, { url, host: via, pty }])
  }
  links.go = (url, kind, host) => {
    const w = linkWay(kind, host, { openLinks: openLinks(), openGitLinks: openGitLinks() })
    openLink(url, w.host, undefined, w.mode)
  }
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

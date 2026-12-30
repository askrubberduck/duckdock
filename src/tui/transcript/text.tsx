// The transcript's text pieces: the markdown block (Md), a tag's chip (RefText), a ticket's link (TicketText) and the
// link click (useLinkClick).

import {
  getLinkId,
  MouseButton,
  TargetChannel,
  type MouseEvent,
  type OptimizedBuffer,
  type SyntaxStyle,
} from '@opentui/core'
import { useRenderer } from '@opentui/react'
import { memo, useEffect, useRef } from 'react'

import { sentRefs } from '../../client/chat/complete.ts'
import { ticketSpans, useTicketsSeen } from '../../client/tickets/links.ts'
import { type SessionId } from '../../protocol.ts'
import { mdNode, ticketMd } from '../md.ts'
import { C } from '../views.tsx'

// A plain left click on a link (OpenTUI's markdown marks bare URLs and [label](url)) hands go its whole URL, even
// wrapped or cut: the press notes the cell and its link, any drag (it selects) forgets them, and the release on
// that cell opens the link only if it is still the one pressed. The link under the pointer is drawn bright.
const BRIGHTEN = new Float32Array([0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1]) // halfway to white
export function useLinkClick(go: (url: string) => void) {
  const r = useRenderer()
  const press = useRef<{ x: number; y: number; url: string } | null>(null)
  // The pointer's cell; its link is read off the frame being drawn, so text moving under a still pointer counts.
  // ponytail: a render per pointer move over the transcript.
  const over = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    const draw = (buf: OptimizedBuffer) => {
      const p = over.current
      if (!p) return
      const at = buf.buffers.attributes,
        id = getLinkId(at[p.y * buf.width + p.x] ?? 0),
        m: number[] = []
      if (!id) return
      for (let i = 0; i < at.length; i++)
        if (getLinkId(at[i]!) === id) m.push(i % buf.width, Math.floor(i / buf.width), 1)
      buf.colorMatrix(BRIGHTEN, new Float32Array(m), 1, TargetChannel.FG)
    }
    r.addPostProcessFn(draw)
    return () => r.removePostProcessFn(draw)
  }, [])
  const hover = (m: MouseEvent | null) => ((over.current = m && { x: m.x, y: m.y }), r.requestRender())
  return {
    onMouseMove: hover,
    onMouseOver: hover, // also after a render puts another renderable under the pointer
    onMouseOut: () => hover(null),
    onMouseDown: (m: MouseEvent) => {
      const url = m.button === MouseButton.LEFT && r.getLinkAt(m.x, m.y)
      press.current = url ? { x: m.x, y: m.y, url } : null
    },
    onMouseDrag: () => void (press.current = null),
    onMouseUp: (m: MouseEvent) => {
      const p = press.current
      press.current = null
      if (p && p.x === m.x && p.y === m.y && r.getLinkAt(m.x, m.y) === p.url) go(p.url)
    },
  }
}
const MD = mdNode(C)
// Its ticket keys link (ticketMd).
export const Md = memo(function Md({ text, syntax }: { text: string; syntax: SyntaxStyle }) {
  useTicketsSeen()
  return (
    <markdown
      content={ticketMd(text)}
      syntaxStyle={syntax}
      fg={C.text}
      renderBlock={MD}
    />
  )
})
// The human's text: the tags hostd read (sentRefs) link by their tag, openLink opening a chat or a file (app.tsx
// openTag); the rest as TicketText.
export function RefText({ s, session }: { s: string; session: SessionId }) {
  let at = 0
  return [
    ...sentRefs(s, session).flatMap((r) => {
      const tag = s.slice(r.from, r.to),
        head = s.slice(at, r.from)
      at = r.to
      return [
        <TicketText
          key={`t${r.from}`}
          s={head}
        />,
        <a
          key={r.from}
          href={tag}
        >
          <span fg={C.link}>
            <u>{tag}</u>
          </span>
        </a>,
      ]
    }),
    <TicketText
      key="end"
      s={s.slice(at)}
    />,
  ]
}
// Plain text in a <text> with its ticket keys that link (client/tickets/links.ts) underlined in the accent, a click opening
// the key's popup (openLink, as Md's).
export function TicketText({ s }: { s: string }) {
  useTicketsSeen()
  return ticketSpans(s).map((x, i) =>
    typeof x === 'string' ? (
      x
    ) : (
      <a
        key={i}
        href={x.ref.key}
      >
        <span fg={C.link}>
          <u>{x.raw}</u>
        </span>
      </a>
    ),
  )
}

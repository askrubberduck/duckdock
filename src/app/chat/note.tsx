/** @jsxImportSource react */
// A message that came to the chat or left it (client/chat/note.ts), one block for each source and direction.

import { type CSSProperties, type ReactNode, useContext } from 'react'

import { type Note, noteArrow } from '../../client/chat/note.ts'
import { type OpenKey } from '../../client/chat/transcript.ts'
import { fmtTime, fullTime } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import { Chev } from '../ui/icons.tsx'
import { Fold } from '../ui/ui.tsx'
import { Markdown, TicketText } from './markdown.tsx'
import { CopyBtn, type Link, Opens, Row } from './rows.tsx'

// at: its text's fold; raw: the text as the agent got it, frame and all, on a click; foot: its actions. One that only
// reminds or informs is a tool row, the raw text its body.
export function NoteBlock({
  n,
  ts,
  at,
  link,
  raw,
  foot,
}: {
  n: Note
  ts: number
  at: OpenKey
  link?: Link
  raw?: { at: OpenKey; text: string }
  foot?: ReactNode
}) {
  const o = useContext(Opens),
    open = o.isOpen(at, false),
    rawOpen = !!raw && o.isOpen(raw.at, false),
    go = n.chat && link?.(n.chat.id).open,
    tone = { '--c': `var(--${n.tone})` } as CSSProperties
  const mark = (
      <span className="g">
        {n.glyph} {noteArrow(n)}
      </span>
    ),
    time = (
      <span
        className="t"
        title={fullTime(ts)}
      >
        {fmtTime(ts)}
      </span>
    ),
    framed = raw && <pre className="log">{raw.text}</pre>
  if (n.quiet)
    return (
      <Row
        at={at}
        className="tool-step note-line"
        style={tone}
        head={
          <>
            <span className="hstack mono">
              {mark}
              <span className="flex-none">{n.label}</span>
              <b className="trunc">
                {n.state?.text}: {n.text.split('\n', 1)[0]}
              </b>
            </span>
            <span className="meta">{time}</span>
          </>
        }
      >
        {framed}
      </Row>
    )
  return (
    <div
      className="note"
      style={tone}
    >
      <div className="note-h">
        {mark}
        <b>{n.label}</b>
        {go ? (
          <button
            className="link name trunc"
            onClick={go}
          >
            {n.chat!.title}
          </button>
        ) : (
          (n.chat || n.by) && <span className="name trunc">{n.chat?.title ?? n.by}</span>
        )}
        {n.ticket && <TicketText s={n.ticket} />}
        {n.state && <span className={`state trunc ${n.state.role ?? ''}`}>· {n.state.text}</span>}
        {time}
        <CopyBtn text={n.text} />
      </div>
      {n.quote && <div className="muted trunc">{n.quote}</div>}
      <Fold
        open={open}
        toggle={() => o.toggle(at, open)}
      >
        {n.title && (
          <b className="strong">
            <TicketText s={n.title} />
          </b>
        )}
        <Markdown text={n.text} />
      </Fold>
      {raw && (
        <button
          type="button"
          className="btn ghost sm"
          aria-expanded={rawOpen}
          onClick={() => o.toggle(raw.at, rawOpen)}
        >
          <Chev />
          {t('msg.asGot')}
        </button>
      )}
      {rawOpen && framed}
      {foot && <div className="decision-actions">{foot}</div>}
    </div>
  )
}

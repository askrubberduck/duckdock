/** @jsxImportSource react */
// A chat's words to the board and to the factory, as rows: a feed_post and a line chat's factory say.

import { createContext, useContext } from 'react'

import { type BoardSay, quoteOf, who } from '../client/board.ts'
import { fmtTime, fullTime } from '../client/look.ts'
import { disputeState, type FactorySay } from '../client/tools.ts'
import { type OpenKey } from '../client/transcript.ts'
import { t, tn } from '../i18n/index.ts'
import { type FactoryItem } from '../protocol.ts'
import { Opens, type Link } from './chat-rows.tsx'
import { Markdown, TicketText } from './markdown.tsx'
import { Icon } from './ui/icons.tsx'

// A chat's feed_post, as its own words (DD-171): to the board, or a reply naming the post's author (a link to that
// chat) and quoting it; its tags; the text. A failed one stays its tool row.
export function BoardSayRow({ p, ts, link }: { p: BoardSay; ts: number; link?: Link }) {
  const a = p.to?.author,
    go = a?.kind === 'chat' ? link?.(a.id).open : undefined
  return (
    <div className="msg-out">
      <div className="msg-head">
        <Icon
          name="board"
          size={12}
        />
        <span>
          {t(p.reply ? 'say.reply' : 'say.board')}
          {a && ' · '}
          {a
            && (go ? (
              <button
                className="link"
                onClick={go}
              >
                {who(a)}
              </button>
            ) : (
              who(a)
            ))}
        </span>
        {p.tags.length > 0 && (
          <span className="say-tags">
            {p.tags.map((x, i) => (
              <span
                key={i}
                className="trunc"
              >
                {x.kind === 'ticket' ? (
                  <TicketText s={`#${x.ref}`} />
                ) : x.kind === 'chat' ? (
                  `@${link?.(x.ref).title ?? x.ref}`
                ) : (
                  '@human'
                )}
              </span>
            ))}
          </span>
        )}
        <span
          className="t"
          title={fullTime(ts)}
        >
          {fmtTime(ts)}
        </span>
      </div>
      {p.to && <div className="msg-quote trunc">{quoteOf(p.to)}</div>}
      <div className="msg-body">
        <TicketText s={p.text} />
      </div>
    </div>
  )
}

// A line chat's words to the factory (DD-172): what they are, its ticket, a dispute's state; the title and the first
// lines, the rest (as markdown) on expand.
const SAY_TONE = { waits: ' warn', kept: '', dropped: ' ok' } as const
// The open chat's factory item (its lane's): where a dispute stands.
export const LineItem = createContext<Pick<FactoryItem, 'dispute'> | undefined>(undefined)
export function FactorySayRow({ p, ts, at }: { p: FactorySay; ts: number; at: OpenKey }) {
  const o = useContext(Opens),
    open = o.isOpen(at, false),
    state = disputeState(p, useContext(LineItem))
  return (
    <div className="msg-out fac">
      <div className="msg-head">
        <span className="glyph">⚡</span>
        <span>
          {t('fsay.to')} · <b>{p.label}</b>
          {p.key && (
            <>
              {' · '}
              <TicketText s={p.key} />
            </>
          )}
        </span>
        {state && <span className={`pill${SAY_TONE[state]}`}>{t(`fsay.${state}`)}</span>}
        <span
          className="t"
          title={fullTime(ts)}
        >
          {fmtTime(ts)}
        </span>
      </div>
      {p.title && (
        <b className="strong">
          <TicketText s={p.title} />
        </b>
      )}
      {open ? (
        <Markdown text={p.text} />
      ) : (
        p.lines.length > 0 && (
          <div className="msg-body muted">
            <TicketText s={p.lines.join('\n')} />
          </div>
        )
      )}
      {p.more && (
        <button
          className="link"
          onClick={() => o.toggle(at, open)}
        >
          {open ? t('fsay.collapse') : `${tn('fsay.chars', p.text.length)} · ${t('fsay.expand')}`}
        </button>
      )}
    </div>
  )
}

/** @jsxImportSource react */
// The ticket's dialogue on its page (client/factory/talk.ts): who said what, the need that waits for the human as its last
// card (children), the rounds side by side, and a message to one of the ticket's chats.
import { Fragment, useState, type ReactNode } from 'react'

import type { shownNeed } from '../../client/factory/lane.ts'
import { readTalk, useTalk } from '../../client/factory/reads.ts'
import { dialogueOf, type Recipient, recipientsOf } from '../../client/factory/talk.ts'
import { clock, when } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { t } from '../../i18n/index.ts'
import type { FactoryItem, Session, SessionId } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { roleClass } from '../chat/cards.tsx'
import { Markdown } from '../chat/markdown.tsx'
import { imeKey } from '../keys.ts'
import { Select } from '../ui/menu.tsx'

type Dialogue = ReturnType<typeof dialogueOf>
type Mark = NonNullable<Extract<Dialogue['runs'][number]['rows'][number], { who: string }>['mark']>
const Marks = ({ of }: { of: Mark }) =>
  of.map(([text, role], n) => (
    <span
      key={n}
      className={role === 'text' ? undefined : roleClass(role) || 'muted'}
    >
      {text}
    </span>
  ))

const Rows = ({ rows }: { rows: Dialogue['runs'][number]['rows'] }) =>
  rows.map((r) =>
    'round' in r ? (
      <div
        key={r.id}
        className="talk-round"
        data-round={r.round}
      >
        {t('talk.round', { n: r.round })}
      </div>
    ) : (
      <div
        key={r.id}
        className="talk-row"
        data-who={r.who}
      >
        <time title={when(r.ts)}>{clock(r.ts)}</time>
        {r.who && <b>{r.who}</b>}
        <div className="talk-text">
          {r.mark && (
            <div>
              <Marks of={r.mark} />
            </div>
          )}
          {r.text && (r.md ? <Markdown text={r.text} /> : <pre>{r.text}</pre>)}
          {r.crits?.map((c) => (
            <pre key={c.id}>
              <span className="muted">{c.id}</span> {c.evidence}
            </pre>
          ))}
        </div>
      </div>
    ),
  )

function Rounds({ of }: { of: NonNullable<Dialogue['rounds']> }) {
  const cell = (c: (typeof of.rows)[number]['builder'], none: string) => (
    <td>
      {c ? <Marks of={[c.mark]} /> : <span className="muted">{none}</span>}
      {c?.note && <small>{c.note}</small>}
    </td>
  )
  return (
    <details className="talk-rounds">
      <summary>{t('talk.rounds', { n: of.rows.length })}</summary>
      <div className="talk-table">
        <table>
          <thead>
            <tr>
              <th />
              {of.seats.map((s) => (
                <th key={s}>{s}</th>
              ))}
              <th>{t('talk.builder')}</th>
            </tr>
          </thead>
          <tbody>
            {of.rows.map((r) => (
              <tr key={r.round}>
                <th>{t('talk.round', { n: r.round })}</th>
                {r.cells.map((c, n) => (
                  <Fragment key={n}>{cell(c, t('talk.notJudged'))}</Fragment>
                ))}
                {cell(r.builder, '—')}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

function Write({
  to,
  owed,
  off,
  send,
}: {
  to: Recipient[]
  owed: boolean
  off: boolean
  send: (session: SessionId, text: string) => Promise<unknown>
}) {
  const [picked, setPicked] = useState<SessionId>(),
    [text, setText] = useState(''),
    [busy, setBusy] = useState(false)
  // a draft stays with the chat it was written for: once that chat is gone, the human picks again
  const r = to.find((x) => x.session === picked) ?? (text.trim() ? undefined : to[0]),
    shut = off || busy || !r || !text.trim()
  const go = () => {
    if (shut || !r) return
    setBusy(true)
    void send(r.session, text.trim())
      .then(
        () => setText(''),
        (e) => notify(e),
      )
      .finally(() => setBusy(false))
  }
  return (
    <form
      className="talk-write"
      onSubmit={(e) => (e.preventDefault(), go())}
    >
      <div className="hrow gap-2">
        <span className="muted">{t('talk.to')}</span>
        <Select
          value={r?.session ?? ('' as const)}
          options={to.map((x) => ({ value: x.session as string, label: x.name }))}
          onChange={(x) => setPicked(to.find((y) => y.session === x)?.session)}
          label={t('talk.to')}
        />
        <span className="muted">
          {[!r && t('talk.gone'), owed && t('talk.noDecision'), r?.waits && t('talk.waits', { name: r.name })]
            .filter(Boolean)
            .join(' ')}
        </span>
      </div>
      <div className="talk-field">
        <textarea
          className="textarea"
          rows={2}
          value={text}
          disabled={off}
          placeholder={t('talk.write')}
          aria-label={t('talk.write')}
          onChange={(e) => (setText(e.target.value), setPicked(r?.session ?? picked))}
          onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && !imeKey(e.nativeEvent) && (e.preventDefault(), go())}
        />
        <button
          className="btn sm solid"
          disabled={shut}
        >
          {t('chat.send')}
        </button>
      </div>
    </form>
  )
}

export function TicketTalk({
  client,
  host,
  i,
  need,
  sessions,
  off,
  children,
}: {
  client: WsClient
  host: string
  i: FactoryItem
  need: ReturnType<typeof shownNeed>
  sessions: readonly Session[]
  off: boolean
  children: ReactNode
}) {
  const talk = useTalk(client, host, i)?.v ?? [],
    d = dialogueOf(talk, i, need),
    to = recipientsOf(i, sessions),
    past = d.runs.filter((r) => r.run !== i.run),
    now = d.runs.find((r) => r.run === i.run)
  if (!d.runs.length && !to.length) return children
  const send = (session: SessionId, text: string) =>
    client.call(host, 'session.send', { session, text }).then(() => void readTalk(client.call, host, i).catch(() => {}))
  return (
    <section
      className="sec talk"
      aria-label={t('talk.title')}
    >
      <h4>{t('talk.title')}</h4>
      {past.map((r) => (
        <details key={r.run}>
          <summary>{t('page.st.run', { n: r.run })}</summary>
          <Rows rows={r.rows} />
        </details>
      ))}
      {now && <Rows rows={now.rows} />}
      {to.flatMap((r) =>
        r.queue.map((text, n) => (
          <div
            key={`${r.session}/${n}`}
            className="talk-row"
          >
            <time>{t('talk.queued')}</time>
            <b>→ {r.name}</b>
            <div className="talk-text">
              <pre>{text}</pre>
            </div>
          </div>
        )),
      )}
      {children}
      {d.rounds && <Rounds of={d.rounds} />}
      {to.length > 0 && (
        <Write
          to={to}
          owed={!!need}
          off={off}
          send={send}
        />
      )}
    </section>
  )
}

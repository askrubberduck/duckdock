/** @jsxImportSource react */
// The ticket card (design-factory-floor §4), the same from the Floor, the Board and the YOU strip: key, project, kind
// and title, then PHASE COND DETAIL; the answer form on top while it waits for the human; its acts; its history, a step
// each (time, who, what, its verdict, open chat ›, a rework indented ↺); its facts, limits and prompt under details ›.
// A drawer at the right (60% on a tablet, the whole screen with a back arrow on a phone); Esc closes it (the screen's
// keys). Render functions, as factory-floor.tsx's.
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'

import type { Fmt } from '../client/fmt.ts'
import { linkOf, pathText, stepsOf, titleOf, type Station } from '../client/lane.ts'
import { fmtTime, REWORK_GLYPH } from '../client/look.ts'
import { kindName, t } from '../i18n/index.ts'
import type { FactoryItem, Session } from '../protocol.ts'
import { ann } from './factory-floor.tsx'
import { InspectBody, type InspectAct } from './factory-inspect.tsx'
import type { FactoryProject } from './factory-parts.tsx'
import { links } from './markdown.tsx'
import type { Client } from './modals.tsx'

// The drawer, in body (an ancestor's transform clips even a fixed box); no document: a server render (tests).
export function drawer(label: string, close: () => void, head: ReactNode, card: string, children: ReactNode) {
  const box = (
    <aside
      className="ff-drawer"
      role="dialog"
      aria-label={label}
      data-card={card}
    >
      <div className="dh">
        <div className="row">
          <button
            className="back"
            aria-label={t('factory.card.back')}
            onClick={close}
          >
            ‹
          </button>
          {head}
          <button
            className="x"
            aria-label={t('settings.close')}
            onClick={close}
          >
            ×
          </button>
        </div>
      </div>
      <div className="db">{children}</div>
    </aside>
  )
  return <InBody>{box}</InBody>
}
const InBody = ({ children }: { children: ReactNode }) =>
  globalThis.document ? createPortal(children, document.body) : children

// Who took a step: its agent, who decided it, else the line.
const whoOf = (s: Station, i: FactoryItem) =>
  s.agent ?? s.by ?? (s.kind === 'run' && s.run === i.run ? i.agent : null) ?? t('factory.card.line')

export function ticketCard({
  client,
  p,
  i,
  f,
  form,
  acts,
  chat,
  openChat,
  close,
  more,
  setMore,
}: {
  client: Client
  p: FactoryProject
  i: FactoryItem
  f: Fmt
  form: ReactNode // its answer form, while it waits for the human
  acts: InspectAct[]
  chat: (id: string | null) => Session | undefined
  openChat: (s: Session) => void
  close: () => void
  more: boolean // its details open
  setMore: (on: boolean) => void
}) {
  // the chat a step opens: its run's builder, its reviewers' reviewer (the current run's; an earlier one's is gone)
  const chatOf = (s: Station) =>
    s.run === i.run
      ? s.kind === 'run'
        ? chat(i.session)
        : s.kind === 'reviewers'
          ? chat(i.reviewer)
          : undefined
      : undefined
  const steps = stepsOf(i, p.log)
  return drawer(
    `${i.key} ${titleOf(i)}`,
    close,
    <span className="mono">
      {i.key} · {p.name} · {kindName(i.kind)}
    </span>,
    i.key,
    <>
      <h2>{titleOf(i)}</h2>
      <div className="flh">{ann(f, true)}</div>
      {form && <div className={`ans${f.cond === 'YOU' ? ' you' : ''}`}>{form}</div>}
      {acts.length > 0 && (
        <div
          className="fac-insp-acts"
          role="group"
          aria-label={t('factory.insp.acts')}
          data-acts
        >
          {acts.map((x) => (
            <button
              key={x.label}
              className={`sm${x.primary ? ' primary' : ''}${x.danger ? ' danger' : ''}`}
              title={x.title}
              disabled={x.disabled}
              onClick={() => x.act()}
            >
              {x.label}
            </button>
          ))}
        </div>
      )}
      <ol
        className="story"
        aria-label={t('factory.card.history')}
      >
        {steps.map((s, n) => {
          const c = chatOf(s),
            url = linkOf(s.reason ?? null),
            verdict = s.gate ?? (s.verdict ? (s.verdict.pass ? 'pass' : 'fail') : s.mark === 'x' ? 'fail' : null)
          return (
            <li
              key={n}
              className={[
                (s.mark === 'c' || s.mark === 'w') && 'now',
                s.back && 'back',
                s.mark === 'x' && 'badst',
                s.mark === 'f' && 'ahead',
              ]
                .filter(Boolean)
                .join(' ')}
              data-step={s.kind}
            >
              <div className="sm">
                {s.ts ? <span>{fmtTime(s.ts)}</span> : null}
                <span className="who">{whoOf(s, i)}</span>
              </div>
              <div className="wt">
                {s.back && `${REWORK_GLYPH} `}
                {pathText(s)}
                {verdict && (
                  <span className={`vd ${verdict === 'fail' || verdict === 'kill' ? 'fail' : 'pass'}`}>{verdict}</span>
                )}
              </div>
              {s.reason && !url && <div className="sub">{s.reason}</div>}
              {url && (
                <button
                  className="chatl"
                  onClick={() => links.open(url)}
                >
                  {url}
                </button>
              )}
              {c && (
                <button
                  className="chatl"
                  onClick={() => openChat(c)}
                >
                  {t('factory.card.openChat')} ›
                </button>
              )}
            </li>
          )
        })}
      </ol>
      <details
        className="more"
        onToggle={(e) => setMore(e.currentTarget.open)}
      >
        <summary>{t('factory.card.details')}</summary>
        {more && (
          <>
            <InspectBody
              client={client}
              p={p}
              i={i}
              model={chat(i.session)?.model}
            />
            <div className="fac-quote">
              <span className="fac-lab">{t('factory.card.prompt')}</span>
              <pre>{i.prompt}</pre>
            </div>
          </>
        )}
      </details>
    </>,
  )
}

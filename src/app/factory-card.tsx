/** @jsxImportSource react */
// The ticket card (design-factory-floor §4), the same from the Floor, the Board and the YOU strip: key, project, kind
// and title, then PHASE COND DETAIL; the answer form on top while it waits for the human; its acts; its limits; Log and,
// with a workspace, Diff (its branch against its base, the workspace's diff view); the Log its history, a step each
// (time, who, what, its verdict, open chat ›, a rework indented ↺) and its facts and prompt under details ›.
// A drawer at the right (60% on a tablet, the whole screen with a back arrow on a phone); Esc closes it (the screen's
// keys). Render functions, as factory-floor.tsx's.
import { lazy, Suspense, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import type { Fmt } from '../client/fmt.ts'
import { itemWorkspace, limitsOf, linkOf, pathText, stepsOf, titleOf, type Station } from '../client/lane.ts'
import { fmtTime, REWORK_GLYPH } from '../client/look.ts'
import { kindName, t } from '../i18n/index.ts'
import type { FactoryItem, Session, WorkspaceId } from '../protocol.ts'
import { loadDiff, useChanges } from './changes.tsx'
import { ann } from './factory-floor.tsx'
import { InspectBody, type InspectAct } from './factory-inspect.tsx'
import type { FactoryProject } from './factory-parts.tsx'
import { links } from './markdown.tsx'
import type { Client } from './modals.tsx'
import { Empty } from './ui/ui.tsx'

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

// The Diff tab: its workspace's branch against its base, read-only (no revert, no comment).
const ChangesView = lazy(loadDiff)
function CardDiff({ client, host, ws }: { client: Client; host: string; ws: WorkspaceId }) {
  const c = useChanges({
    client,
    at: { host, ws },
    on: true,
    branch: null,
    tick: 0,
    bases: [],
    confirm: () => {},
    canRevert: false,
  })
  return (
    <Suspense fallback={<Empty>{t('common.loading')}</Empty>}>
      <ChangesView
        c={c}
        menu={{ dots: () => null, items: () => [] }}
      />
    </Suspense>
  )
}
export type CardTab = 'log' | 'diff'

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
  tab,
  setTab,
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
  tab: CardTab
  setTab: (tab: CardTab) => void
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
  const ws = itemWorkspace(p.host, i)?.id,
    shown = ws ? tab : 'log'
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
      {!i.writes && (
        <div data-limits>
          <span className="fac-lab">{t('factory.card.limits')}</span>
          <div className="dim small">{limitsOf(i, p.config).join(' · ')}</div>
        </div>
      )}
      {ws && (
        <div
          className="tabs"
          role="tablist"
        >
          {(['log', 'diff'] as const).map((v) => (
            <button
              key={v}
              role="tab"
              aria-selected={shown === v}
              onClick={() => setTab(v)}
            >
              {t(`factory.card.${v}`)}
            </button>
          ))}
        </div>
      )}
      {ws && shown === 'diff' && (
        <CardDiff
          client={client}
          host={p.host}
          ws={ws}
        />
      )}
      {shown === 'log' && (
        <>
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
                      <span className={`vd ${verdict === 'fail' || verdict === 'kill' ? 'fail' : 'pass'}`}>
                        {verdict}
                      </span>
                    )}
                  </div>
                  {s.reason && !url && <div className="sub">{s.reason}</div>}
                  {url && (
                    <button
                      className="chatl"
                      onClick={() => links.git(url, p.host)}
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
        </>
      )}
    </>,
  )
}

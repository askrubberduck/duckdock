/** @jsxImportSource react */
// The ticket card (design-factory-floor §4), the same from the Floor, the Board and the YOU strip: key, project, kind
// and title, then PHASE COND DETAIL; the answer form on top while it waits for the human; its acts; its limits; Log and,
// with a workspace, Diff (its branch against its base, the workspace's diff view); the Log its history, a step each
// (time, who, what, its verdict, open chat ›, a rework indented ↺) and its facts and prompt under details ›.
// The floor's inspector column at the right (a drawer on a tablet, the whole screen with a back arrow on a phone); Esc
// closes it (the screen's keys). Render functions, as factory-floor.tsx's.
import { lazy, Suspense, type ReactNode } from 'react'

import type { Fmt } from '../client/fmt.ts'
import { itemWorkspace, limitsOf, linkOf, pathText, stepsOf, titleOf, whoOf, type Station } from '../client/lane.ts'
import { fmtTime, REWORK_GLYPH } from '../client/look.ts'
import { kindName, t } from '../i18n/index.ts'
import type { FactoryItem, Session, SessionId, WorkspaceId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { loadDiff, useChanges } from './changes.tsx'
import { ann } from './factory-floor.tsx'
import { InspectBody, type InspectAct } from './factory-inspect.tsx'
import type { FactoryProject } from './factory-parts.tsx'
import { links } from './markdown.tsx'
import { Empty, IconButton } from './ui/ui.tsx'

// The inspector (factory.html): the floor's right column; head its mono line, title its name in bold.
export function drawer(
  label: string,
  close: () => void,
  head: ReactNode,
  card: string,
  children: ReactNode,
  title?: string,
) {
  return (
    <aside
      className="ff-drawer"
      role="dialog"
      aria-label={label}
      data-card={card}
    >
      <div className="insp-head">
        <IconButton
          icon="arrowLeft"
          className="back"
          label={t('factory.card.back')}
          onClick={close}
        />
        <div className="dt">
          <div className="mono xs muted trunc">{head}</div>
          {title && <b>{title}</b>}
        </div>
        <IconButton
          icon="x"
          className="close"
          label={t('settings.close')}
          onClick={close}
        />
      </div>
      <div className="db">{children}</div>
    </aside>
  )
}

// The Diff tab: its workspace's branch against its base, read-only (no revert, no comment).
const ChangesView = lazy(loadDiff)
function CardDiff({ client, host, ws }: { client: WsClient; host: string; ws: WorkspaceId }) {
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
  client: WsClient
  p: FactoryProject
  i: FactoryItem
  f: Fmt
  form: ReactNode // its answer form, while it waits for the human
  acts: InspectAct[]
  chat: (id: SessionId | null) => Session | undefined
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
    `${i.key} · ${p.name} · ${kindName(i.kind)}`,
    i.key,
    <>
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
              className={`btn sm${x.primary ? ' solid' : ''}${x.danger ? ' danger' : ''}`}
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
          <div className="section-label">{t('factory.card.limits')}</div>
          <div className="meta">{limitsOf(i, p.config).join(' · ')}</div>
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
              className={`tab${shown === v ? ' on' : ''}`}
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
                      className="link muted chatl"
                      onClick={() => links.git(url, p.host)}
                    >
                      {url}
                    </button>
                  )}
                  {c && (
                    <button
                      className="link muted chatl"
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
    titleOf(i),
  )
}

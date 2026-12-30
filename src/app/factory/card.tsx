/** @jsxImportSource react */
// The ticket card (design-factory-floor §4), the same from the Floor, the Board and the YOU strip: key, project, kind
// and title, then PHASE COND DETAIL; the answer form on top while it waits for the human; its acts; its limits; Log and,
// with a workspace, Diff (its branch against its base, the workspace's diff view); the Log its history, a step each
// (time, who, what, its verdict, open chat ›, a rework indented ↺) and its facts and prompt under details ›.
// The floor's inspector column at the right (a drawer on a tablet, the whole screen with a back arrow on a phone); Esc
// closes it (the screen's keys). Render functions, as factory/floor.tsx's.
import { lazy, Suspense, type ReactNode } from 'react'

import type { Fmt } from '../../client/factory/codes.ts'
import {
  isCurrent,
  itemWorkspace,
  limitsOf,
  linkOf,
  pathText,
  trailOf,
  titleOf,
  whoOf,
  type Station,
} from '../../client/factory/lane.ts'
import { REWORK_GLYPH } from '../../client/look.ts'
import { fmtTime } from '../../client/time.ts'
import { kindName, t } from '../../i18n/index.ts'
import {
  builderOf,
  reviewerOf,
  stepChatOf,
  type FactoryItem,
  type Session,
  type SessionId,
  type WorkspaceId,
} from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { links } from '../chat/markdown.tsx'
import { loadDiff, useChanges } from '../files/changes.tsx'
import { Icon } from '../ui/icons.tsx'
import { Select } from '../ui/menu.tsx'
import { IconButton, Tabs, Loading } from '../ui/ui.tsx'
import { ann } from './floor.tsx'
import { InspectBody, type InspectAct } from './inspect.tsx'
import type { FactoryProject } from './parts.tsx'

// The inspector (factory.html): the floor's right column; head its mono line, title its name in bold.
export function drawer(
  label: string,
  close: () => void,
  head: ReactNode,
  card: string,
  children: ReactNode,
  title?: string,
  act?: ReactNode,
) {
  return (
    <aside
      className="inspector ff-drawer"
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
        <div className="grow">
          <div className="mono xs muted trunc">{head}</div>
          {title && <b>{title}</b>}
        </div>
        {act}
        <IconButton
          icon="x"
          className="close"
          label={t('settings.close')}
          onClick={close}
        />
      </div>
      <div className="insp-body">{children}</div>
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
    <Suspense fallback={<Loading />}>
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
  openTalk,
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
  chat: (id: SessionId | undefined) => Session | undefined
  openChat: (s: Session) => void
  openTalk?: () => void // its page, where its dialogue is
  close: () => void
  more: boolean // its details open
  setMore: (on: boolean) => void
  tab: CardTab
  setTab: (tab: CardTab) => void
}) {
  // the chat a step opens: its run's builder, its review's reviewer (the current run's; an earlier one's is gone)
  const chatOf = (s: Station) =>
    s.run === i.run
      ? s.kind === 'run'
        ? chat(builderOf(i)?.session)
        : s.kind === 'review'
          ? chat(reviewerOf(i)?.session)
          : isCurrent(s)
            ? chat(stepChatOf(i)?.session)
            : undefined
      : undefined
  const steps = trailOf(i, p.log),
    run = chat(builderOf(i)?.session) // its chat: one Open chat in the head
  const ws = itemWorkspace(p.host, i)?.id,
    shown = ws ? tab : 'log'
  return drawer(
    `${i.key} ${titleOf(i)}`,
    close,
    `${i.key} · ${p.name} · ${kindName(i.kind)}`,
    i.key,
    <>
      <div>{ann(f)}</div>
      {form && <div className={`decision${f.cond === 'YOU' ? '' : ' settled'}`}>{form}</div>}
      {acts.length > 0 && (
        <div
          className="hrow flex-wrap gap-2"
          role="group"
          aria-label={t('factory.insp.acts')}
          data-acts
        >
          {acts.map((x, n) =>
            x.cls ? (
              // the class acts as one select, where the first stood
              acts.findIndex((y) => y.cls) === n && (
                <span
                  key="class"
                  className="hstack gap-1"
                >
                  <span className="meta">{t('factory.class')}</span>
                  <Select
                    label={t('factory.class')}
                    value={i.class ?? ''}
                    options={[
                      { value: i.class ?? '', label: i.class ?? t('factory.classNone') },
                      ...acts.flatMap((y) => (y.cls ? [{ value: y.cls, label: y.cls }] : [])),
                    ]}
                    onChange={(c) => acts.find((y) => y.cls === c)?.act()}
                  />
                </span>
              )
            ) : (
              <button
                key={x.label}
                className={`btn sm${x.primary ? ' solid' : ''}${x.danger ? ' danger' : ''}`}
                title={x.title}
                disabled={x.disabled}
                onClick={() => x.act()}
              >
                {x.label}
              </button>
            ),
          )}
        </div>
      )}
      {!i.writes && (
        <div data-limits>
          <div className="section-label">{t('factory.card.limits')}</div>
          <div className="meta">{limitsOf(i).join(' · ')}</div>
        </div>
      )}
      {ws && (
        <Tabs>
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
        </Tabs>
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
          <div
            role="list"
            aria-label={t('factory.card.history')}
          >
            {steps.map((s, n) => {
              const c = chatOf(s),
                url = linkOf(s.reason ?? null),
                verdict = s.gate ?? (s.verdict ? (s.verdict.pass ? 'pass' : 'fail') : s.mark === 'x' ? 'fail' : null),
                now = s.mark === 'c' || s.mark === 'w'
              return (
                <div
                  key={n}
                  role="listitem"
                  className="crit"
                  data-step={s.kind}
                  data-mark={s.mark}
                >
                  <span className={s.mark === 'x' ? 'err' : now ? 'ink' : s.mark === 'f' ? 'faint' : 'ok'}>
                    {s.mark === 'x' ? '✕' : now ? '●' : s.mark === 'f' ? '○' : '✓'}
                  </span>
                  <div className="vstack gap-1 items-start grow">
                    <span className="hstack flex-wrap">
                      {s.back && `${REWORK_GLYPH} `}
                      {pathText(s)}
                      {verdict && (
                        <span className={`badge ${verdict === 'fail' || verdict === 'kill' ? 'err' : 'ok'}`}>
                          {verdict}
                        </span>
                      )}
                    </span>
                    <span className="meta">
                      {s.ts ? `${fmtTime(s.ts)} · ` : ''}
                      {whoOf(s, i)}
                    </span>
                    {s.reason && !url && <span className="muted">{s.reason}</span>}
                    {url && (
                      <button
                        className="link muted"
                        onClick={() => links.git(url, p.host)}
                      >
                        {url}{' '}
                        <Icon
                          name="arrowUpRight"
                          size={12}
                        />
                      </button>
                    )}
                    {c && (
                      <button
                        className="link muted"
                        onClick={() => openChat(c)}
                      >
                        {t('factory.card.openChat')} ›
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          <details
            className="vstack"
            onToggle={(e) => setMore(e.currentTarget.open)}
          >
            <summary className="fold-row">
              {t('factory.card.details')} {more ? '⌄' : '›'}
            </summary>
            {more && (
              <>
                <InspectBody
                  client={client}
                  p={p}
                  i={i}
                  model={chat(builderOf(i)?.session)?.model}
                />
                <div className="output">
                  <div className="output-head">{t('factory.card.prompt')}</div>
                  <pre>{i.prompt}</pre>
                </div>
              </>
            )}
          </details>
        </>
      )}
    </>,
    titleOf(i),
    <>
      {openTalk && (
        <button
          className="btn sm"
          onClick={openTalk}
        >
          {t('talk.title')}
        </button>
      )}
      {run && (
        <button
          className="btn sm"
          onClick={() => openChat(run)}
        >
          {t('work.openChat')}
        </button>
      )}
    </>,
  )
}

/** @jsxImportSource react */
// One automation (automations.tsx): its facts, what needs the human, its task and its journal.
import type { ReactNode } from 'react'

import { autoActs, type Automations, useAutoRuns } from '../client/automation-reads.ts'
import {
  type AutoEvent,
  autoFacts,
  autoNote,
  type AutoRow,
  type AutoState,
  eventsOf,
  eventTime,
  eventWord,
  type HostRun,
  hostsText,
  placeText,
  type Repo,
  runWord,
  taskText,
} from '../client/automations.ts'
import { AUTO_LOOK } from '../client/look.ts'
import { run } from '../client/notices.ts'
import { state } from '../client/store.ts'
import { t, tn } from '../i18n/index.ts'
import type { Session, SessionId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import type { Confirm } from './changes.tsx'
import { isRemote } from './tauri.ts'
import { Chev, Icon, type IconName } from './ui/icons.tsx'
import { Empty, Fold, IconButton } from './ui/ui.tsx'

const AUTO_ICON: Record<AutoState, IconName> = {
  draft: 'pencil',
  wait: 'messageSquare',
  hold: 'alert',
  error: 'circleX',
  unknown: 'alert',
  limit: 'clock',
  running: 'activity',
  starting: 'activity',
  queued: 'clock',
  ok: 'check',
  skipped: 'minus',
  off: 'minus',
  fresh: 'clock',
}
const Word = ({ k, children }: { k: AutoState; children?: ReactNode }) => (
  <span className={`au-word ${AUTO_LOOK[k].role}`}>
    <Icon
      name={AUTO_ICON[k]}
      size={14}
    />
    {children ?? t(`auto.state.${k}`)}
  </span>
)
const chatOf = (host: string, id?: SessionId) =>
  id && state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === id)

export function AutomationSheet({
  client,
  autos,
  row,
  repos,
  back,
  edit,
  openChat,
  confirm,
}: {
  client: WsClient
  autos: Automations
  row: AutoRow
  repos: readonly Repo[]
  back: () => void
  edit: () => void
  openChat: (host: string, s: Session) => void
  confirm: Confirm
}) {
  const { a } = row,
    acts = autoActs(client.call),
    { live } = autos
  const full = useAutoRuns(client, a.id),
    runs = full.length ? full : row.runs, // the list's own rows until the journal lands
    events = eventsOf(runs)
  const start = () => run(acts.run(row))
  const facts = autoFacts(row, events[0], hostsText(a, autos.machines, autos.groups), repos)
  return (
    <article className="au-sheet">
      <button
        type="button"
        className="btn ghost au-back"
        onClick={back}
      >
        <Icon name="arrowLeft" />
        {t('auto.back')}
      </button>
      <header className="au-head">
        <h2>{a.name}</h2>
        <span className="badge line">
          <Word k={row.state} />
        </span>
        <span className="grow" />
        {!isRemote && (
          <>
            <IconButton
              icon="trash"
              label={t('common.remove')}
              disabled={!live}
              onClick={() =>
                confirm(t('auto.removeAsk', { name: a.name }), t('common.remove'), () => acts.remove(a.id).then(back))
              }
            />
            <IconButton
              icon="pencil"
              label={t('auto.edit')}
              disabled={!live}
              onClick={edit}
            />
          </>
        )}
        {!(isRemote && a.draft) && (
          <button
            type="button"
            className="btn"
            disabled={!live}
            onClick={() => run(acts.turn(a))}
          >
            {t(a.on ? 'auto.turnOff' : 'auto.turnOn')}
          </button>
        )}
        {!a.draft && (
          <button
            type="button"
            className="btn solid"
            onClick={start}
          >
            <Icon name="play" />
            {t('auto.run')}
          </button>
        )}
      </header>
      <dl className="au-facts">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <Notice
        row={row}
        runs={runs}
        repos={repos}
        again={start}
        edit={live && !isRemote ? edit : undefined}
        openChat={openChat}
      />
      <section>
        <h3>{t(`auto.task.${a.action.kind}`)}</h3>
        <div className={`au-task-text${a.action.kind === 'run' ? ' mono' : ''}`}>{taskText(a)}</div>
      </section>
      {!a.draft && (
        <section>
          <h3>{t('auto.log')}</h3>
          {events.length ? (
            <div className="au-log">
              {events.map((e, i) => (
                <Event
                  key={e.key}
                  e={e}
                  first={i === 0}
                  repos={repos}
                  openChat={openChat}
                />
              ))}
            </div>
          ) : (
            <Empty>{t('auto.logNone')}</Empty>
          )}
        </section>
      )}
    </article>
  )
}

// What needs the human: a draft to accept, a chat that asks, a failure.
function Notice({
  row: { a, state: k },
  runs,
  repos,
  again,
  edit,
  openChat,
}: {
  row: AutoRow
  runs: readonly HostRun[]
  repos: readonly Repo[]
  again: () => void
  edit?: () => void
  openChat: (host: string, s: Session) => void
}) {
  const chatButton = (host: string, s: Session, label: string) => (
    <button
      type="button"
      className="btn accent"
      onClick={() => openChat(host, s)}
    >
      <Icon name="messageSquare" />
      {label}
    </button>
  )
  if (k === 'draft') {
    const at = state.hosts.find((h) => h.sessions.some((s) => s.id === a.draft))?.name,
      s = at && chatOf(at, a.draft)
    return (
      <div className="au-notice">
        <p>{autoNote(k)}</p>
        {s && chatButton(at, s, t('auto.draftChat'))}
      </div>
    )
  }
  const bad = runs.find((r) => r.look === (k === 'hold' ? 'error' : k))
  if (k === 'wait') {
    const s = bad && chatOf(bad.host, bad.session)
    return (
      <div className="au-notice">
        <p>
          <strong>{autoNote(k)}</strong>
          {bad && <span className="muted">{` ${bad.host} · ${placeText(bad.place, repos)}`}</span>}
        </p>
        {s && chatButton(bad.host, s, t('auto.openChat'))}
      </div>
    )
  }
  if (k !== 'hold' && k !== 'error' && k !== 'unknown') return null
  return (
    <div className={`au-notice ${AUTO_LOOK[k].role}`}>
      <div className="grow">
        <strong>{autoNote(k)}</strong>
        {bad?.note && <pre>{bad.note}</pre>}
      </div>
      {edit && (
        <button
          type="button"
          className="btn"
          onClick={edit}
        >
          {t('auto.edit')}
        </button>
      )}
      <button
        type="button"
        className="btn solid"
        onClick={again}
      >
        <Icon name="refresh" />
        {t('auto.retry')}
      </button>
    </div>
  )
}

function Event({
  e,
  first,
  repos,
  openChat,
}: {
  e: AutoEvent
  first: boolean
  repos: readonly Repo[]
  openChat: (host: string, s: Session) => void
}) {
  const { word, look } = eventWord(e)
  const head = (
    <>
      <span className="mono">{eventTime(e)}</span>
      <span className="muted xs">{t(e.manual ? 'auto.byHand' : 'auto.bySchedule')}</span>
      <span className="grow" />
      {e.n > 1 ? (
        <span className="muted">{`${word} · ${tn('auto.times', e.n)}`}</span>
      ) : look ? (
        <Word k={look}>{word}</Word>
      ) : (
        word
      )}
    </>
  )
  if (e.n > 1) return <div className="au-event">{head}</div>
  return (
    <details open={first}>
      <summary className="au-event">
        <Chev />
        {head}
      </summary>
      {e.runs.map((r) => {
        const s = chatOf(r.host, r.session)
        return (
          <div
            key={`${r.host}/${r.id}`}
            className="au-run"
          >
            <span className="grow">{`${r.host} / ${placeText(r.place, repos)}`}</span>
            <Word k={r.look}>{runWord(r)}</Word>
            {s && (
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => openChat(r.host, s)}
              >
                <Icon name="messageSquare" />
                {t('auto.openChat')}
              </button>
            )}
            {(r.ticket ?? r.note) && (
              <div className="au-note muted">
                <Fold>{[r.ticket, r.note].filter(Boolean).join('\n')}</Fold>
              </div>
            )}
          </div>
        )
      })}
    </details>
  )
}

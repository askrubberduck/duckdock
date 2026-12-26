/** @jsxImportSource react */
// The Automations page: the list by what needs the human, and one automation with its facts and journal. The list and
// the journals come from client/automation-reads.ts; the form is automation-form.tsx.
import { type ReactNode, useState } from 'react'

import { type Automations, autoActs, useAutoRuns } from '../client/automation-reads.ts'
import {
  autoFacts,
  autoGroups,
  autoNeeds,
  autoNote,
  type AutoRow,
  type AutoState,
  blankForm,
  type AutoEvent,
  eventsOf,
  eventTime,
  eventWord,
  type AutoForm,
  formOf,
  hostsText,
  type HostRun,
  inText,
  placeText,
  type Repo,
  reposOf,
  runWord,
  scheduleText,
  taskText,
  TEMPLATES,
  templateForm,
} from '../client/automations.ts'
import { useSlowTick } from '../client/clock.ts'
import { kitSource } from '../client/kit-look.ts'
import { AUTO_LOOK } from '../client/look.ts'
import { run } from '../client/notices.ts'
import { state } from '../client/store.ts'
import { t, tn } from '../i18n/index.ts'
import type { Automation, AutomationId, Session, SessionId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { AutomationForm } from './automation-form.tsx'
import type { Confirm } from './changes.tsx'
import { loadout, type Slot } from './models.tsx'
import { UsageBar } from './report.tsx'
import { isRemote } from './tauri.ts'
import { Chev, Icon, type IconName } from './ui/icons.tsx'
import { Empty, Fold, IconButton, Loading } from './ui/ui.tsx'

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
const TPL_ICON = { prs: 'listChecks', deps: 'refresh', digest: 'layers', night: 'terminal' } as const
const Word = ({ k, children }: { k: AutoState; children?: ReactNode }) => (
  <span className={`au-word ${AUTO_LOOK[k].role}`}>
    <Icon
      name={AUTO_ICON[k]}
      size={14}
    />
    {children ?? t(`auto.state.${k}`)}
  </span>
)
export const AutoDot = ({ k }: { k: AutoState }) => (
  <span
    className={`dot ${AUTO_LOOK[k].role}${k === 'running' || k === 'starting' ? ' running' : ''}`}
    role="img"
    aria-label={t(`auto.state.${k}`)}
  />
)
// What a row says at its end: what needs the human, else when it runs next.
const rowEnd = (r: AutoRow) => (!autoNeeds(r) && r.next ? inText(r.next) : t(`auto.state.${r.state}`))

type Editing = { form: AutoForm; tpl?: string; was?: Automation }
export function AutomationsPage({
  client,
  autos,
  id,
  setId,
  close,
  nav,
  openChat,
  confirm,
}: {
  client: WsClient
  autos: Automations
  id?: AutomationId
  setId: (id?: AutomationId) => void
  close: () => void
  nav?: ReactNode
  openChat: (host: string, s: Session) => void
  confirm: Confirm
}) {
  useSlowTick()
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState<Editing | null>(null)
  const { rows, live } = autos
  const groups = autoGroups(rows ?? [], q),
    row = rows?.find((r) => r.a.id === id) ?? (id ? undefined : groups[0]?.rows[0])
  const slot = (): Slot => loadout()[0] ?? { agent: 'claude', model: '' }
  // a paired device makes and changes none (serve refuses it)
  const tpls = TEMPLATES.filter(
      (x) => !isRemote && t(`auto.tpl.${x.id}`).toLowerCase().includes(q.trim().toLowerCase()),
    ),
    repos = reposOf(state.hosts)
  return (
    <section
      className={`work autos${id ? ' reading' : ''}`}
      aria-label={t('auto.title')}
    >
      <UsageBar
        nav={nav}
        title={t('auto.title')}
        all={false}
        close={close}
      >
        {!isRemote && (
          <button
            type="button"
            className="btn solid sm"
            disabled={!live}
            onClick={() => setEdit({ form: blankForm(slot()) })}
          >
            <Icon name="plus" />
            {t('auto.new')}
          </button>
        )}
      </UsageBar>
      {rows && !live && <div className="banner warn au-away">{t('auto.away', { host: kitSource() ?? '…' })}</div>}
      {!rows ? (
        autos.err ? (
          <Empty>{autos.err}</Empty>
        ) : (
          <Loading />
        )
      ) : (
        <div className="au-body">
          <div className="au-list">
            {rows.length > 0 && (
              <input
                className="input"
                type="search"
                value={q}
                aria-label={t('auto.find')}
                placeholder={t('auto.find')}
                onChange={(e) => setQ(e.target.value)}
              />
            )}
            {groups.map((g) => (
              <div
                key={g.k}
                role="group"
                aria-label={t(`auto.group.${g.k}`)}
              >
                <div className="rail-lbl">{`${t(`auto.group.${g.k}`)} · ${g.rows.length}`}</div>
                {g.rows.map((r) => (
                  <button
                    key={r.a.id}
                    type="button"
                    className={`nav-it au-row${r === row ? ' on' : ''}`}
                    aria-current={r === row}
                    onClick={() => setId(r.a.id)}
                  >
                    <AutoDot k={r.state} />
                    <span className="au-name">
                      <strong>{r.a.name}</strong>
                      <small className="muted trunc">
                        {`${scheduleText(r.a)} · ${hostsText(r.a, autos.machines, autos.groups)}`}
                      </small>
                    </span>
                    <span className={`xs ${autoNeeds(r) ? AUTO_LOOK[r.state].role : 'muted'}`}>{rowEnd(r)}</span>
                  </button>
                ))}
              </div>
            ))}
            {tpls.length > 0 && (
              <div
                role="group"
                aria-label={t('auto.templates')}
              >
                <div className="rail-lbl">{t('auto.templates')}</div>
                {tpls.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    className="nav-it"
                    disabled={!live}
                    onClick={() => setEdit({ form: templateForm(x, slot()), tpl: x.id })}
                  >
                    <span className="lead">
                      <Icon name={TPL_ICON[x.id]} />
                      <span className="trunc">{t(`auto.tpl.${x.id}`)}</span>
                    </span>
                    <Icon name="plus" />
                  </button>
                ))}
              </div>
            )}
            {!groups.length && !tpls.length && <Empty>{t('auto.none')}</Empty>}
          </div>
          <div className="au-pane">
            {row ? (
              <Sheet
                key={row.a.id}
                client={client}
                autos={autos}
                row={row}
                repos={repos}
                back={() => setId()}
                edit={() => setEdit({ form: formOf(row.a, slot()), was: row.a })}
                openChat={openChat}
                confirm={confirm}
              />
            ) : (
              !rows.length && (
                <article className="au-sheet">
                  <h2>{t('auto.first')}</h2>
                  <p className="muted">{t('auto.firstNote')}</p>
                </article>
              )
            )}
          </div>
        </div>
      )}
      {edit && (
        <AutomationForm
          client={client}
          autos={autos}
          repos={repos}
          init={edit.form}
          from={edit.tpl}
          was={edit.was}
          slot={slot()}
          close={() => setEdit(null)}
          saved={setId}
        />
      )}
    </section>
  )
}

const chatOf = (host: string, id?: SessionId) =>
  id && state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === id)

function Sheet({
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

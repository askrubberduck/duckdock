/** @jsxImportSource react */
// One automation (automations.tsx): when and where it runs, what needs the human, its task and its journal.
import { type ReactNode, useState } from 'react'

import { autoActs, type Automations, pickedOf, useAutoRuns, useForgeItems } from '../client/automation-reads.ts'
import {
  type AutoEvent,
  autoLine,
  autoNote,
  blindText,
  type AutoRow,
  type AutoState,
  eventsOf,
  eventTime,
  eventWord,
  type HostRun,
  hostsText,
  howText,
  nextText,
  placeText,
  type Repo,
  runWord,
  taskHead,
  taskText,
  there,
} from '../client/automations.ts'
import { autoBot, healthText } from '../client/bots.ts'
import { helperAt, useHelpers } from '../client/helpers.ts'
import { AUTO_LOOK } from '../client/look.ts'
import { automationOwner, useNotes } from '../client/notes.ts'
import { run } from '../client/notices.ts'
import { labOn } from '../client/scope.ts'
import { msg, state } from '../client/store.ts'
import { t, tn } from '../i18n/index.ts'
import { actsAs, botOf, itemRef, type Session, type SessionId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { BotNotice } from './bots.tsx'
import type { Confirm } from './changes.tsx'
import { Link } from './markdown.tsx'
import { NotesPanel } from './notes.tsx'
import { isRemote } from './tauri.ts'
import { Chev, Icon, type IconName } from './ui/icons.tsx'
import { Chip, MenuButton } from './ui/menu.tsx'
import { Empty, Fold, Switch } from './ui/ui.tsx'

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
  unsent: 'alert',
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
// Its last run did not end well: the notice has the button that runs it again.
const failed = (k: AutoState) => k === 'hold' || k === 'error' || k === 'unknown'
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
  openLabs,
  confirm,
}: {
  client: WsClient
  autos: Automations
  row: AutoRow
  repos: readonly Repo[]
  back: () => void
  edit: () => void
  openChat: (host: string, s: Session) => void
  openLabs: () => void
  confirm: Confirm
}) {
  const { a } = row,
    acts = autoActs(client.call),
    { live } = autos
  const full = useAutoRuns(client, a.id),
    runs = full.length ? full : row.runs, // the list's own rows until the journal lands
    events = eventsOf(runs)
  const start = (item?: Parameters<typeof acts.run>[1]) => run(acts.run(row, item))
  const source = a.draft ? undefined : a.sources.find((s) => s.kind === 'forge'),
    fits = useForgeItems(
      client.call,
      row.hosts[0],
      source,
      a.places.flatMap((p) => (p.kind === 'repo' ? [p.origin] : [])),
      { again: row.looked },
    )
  const line = autoLine(a, repos, hostsText(a, autos.machines, autos.groups)),
    bot = autoBot(a, row.hosts[0], autos.bots),
    by = actsAs(a),
    asleep = !!by && !labOn('bots'),
    next = asleep ? '' : bot?.bot && !bot.lack ? healthText(bot.bot) : nextText(row),
    helper = helperAt(useHelpers(client.call, !!by).rows, row.hosts[0], by),
    how = howText(a, helper?.x.name)
  return (
    <article className="au-sheet">
      <button
        type="button"
        className="btn ghost back au-back"
        onClick={back}
      >
        <Icon name="arrowLeft" />
        {t('auto.back')}
      </button>
      <header className="au-head">
        <h2>{a.name}</h2>
        <span className="grow" />
        {!(isRemote && a.draft) && (
          <label className="au-on">
            {t('auto.f.on')}
            <Switch
              checked={a.on}
              disabled={!live}
              onChange={() => run(acts.turn(a))}
            />
          </label>
        )}
        {asleep ? null : source ? (
          <MenuButton
            className="btn"
            items={() =>
              fits.v?.length
                ? fits.v.map((x) => ({
                    label: `${placeText({ kind: 'repo', origin: x.origin }, repos)} ${itemRef(x)}`,
                    hint: x.title,
                    act: () => start({ origin: x.origin, kind: x.kind, id: x.id }),
                  }))
                : [
                    {
                      label: fits.err
                        ? t('auto.blind', { why: msg(fits.err) })
                        : t(fits.v ? 'auto.noItem' : 'common.loading'),
                      disabled: true,
                      act: () => {},
                    },
                  ]
            }
          >
            <Icon name="play" />
            {t('auto.runFor')}
          </MenuButton>
        ) : (
          !a.draft
          && !botOf(a)
          && !failed(row.state) && (
            <button
              type="button"
              className="btn"
              onClick={() => start()}
            >
              <Icon name="play" />
              {t('auto.run')}
            </button>
          )
        )}
        {!isRemote && (
          <MenuButton
            className="icon-btn"
            label={t('menu.more')}
            disabled={!live}
            items={() => [
              { label: t('auto.edit'), act: edit },
              {
                label: t('common.remove'),
                danger: true,
                act: () =>
                  confirm(t('auto.removeAsk', { name: a.name }), t('common.remove'), () =>
                    acts.remove(a.id).then(back),
                  ),
              },
            ]}
          >
            <Icon name="more" />
          </MenuButton>
        )}
      </header>
      <p className="muted au-line">{next ? `${line}. ${next}` : line}</p>
      {row.blind && <p className="warn au-line">{blindText(row)}</p>}
      {bot?.lack && !isRemote && a.on && (
        <BotNotice
          client={client}
          bots={autos.bots}
          kind={bot.kind}
          host={bot.host}
          lack={bot.lack}
          role="err"
        />
      )}
      {asleep && !a.draft && (
        <div className="au-notice">
          <p>{t('auto.botsOff')}</p>
          <button
            type="button"
            className="btn solid"
            onClick={openLabs}
          >
            {t('auto.botsOpen')}
          </button>
        </div>
      )}
      <Notice
        row={row}
        repos={repos}
        again={() => start(pickedOf(row.why))}
        openChat={openChat}
      />
      <section>
        <h3>{taskHead(a)}</h3>
        {taskText(a) && <div className={`au-task-text${a.action.kind === 'run' ? ' mono' : ''}`}>{taskText(a)}</div>}
        {how && <p className="xs muted au-how">{how}</p>}
      </section>
      {!a.draft && a.action.kind === 'chat' && !by && (
        <Memory
          client={client}
          autos={autos}
          row={row}
          again={`${runs[0]?.id}/${runs[0]?.state}`}
          openChat={openChat}
        />
      )}
      {!a.draft && (
        <section>
          <h3>{t('auto.log')}</h3>
          {events.length ? (
            <div className="au-log">
              {events.map((e) => (
                <Event
                  key={e.key}
                  e={e}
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

// What its runs remember, on one of its hosts at a time: each host has its own notes.
function Memory({
  client,
  autos,
  row: { a, hosts },
  again,
  openChat,
}: {
  client: WsClient
  autos: Automations
  row: AutoRow
  again: string
  openChat: (host: string, s: Session) => void
}) {
  const [picked, setPicked] = useState<string>(),
    host = picked && hosts.includes(picked) ? picked : hosts[0],
    notes = useNotes(client.call, a.memory ? host : undefined, automationOwner(a.id), again)
  const title = <h3>{t('notes.title')}</h3>
  if (!a.memory)
    return (
      <section className="vstack gap-2">
        {title}
        <div className="hstack gap-2">
          <p className="grow muted">{t('notes.off')}</p>
          {!isRemote && (
            <button
              type="button"
              className="btn sm"
              disabled={!autos.live}
              onClick={() => run(autoActs(client.call).put({ ...a, memory: true }))}
            >
              {t('notes.turnOn')}
            </button>
          )}
        </div>
      </section>
    )
  if (!host) return null
  return (
    <section className="vstack gap-2">
      <NotesPanel
        key={host}
        notes={notes}
        host={host}
        none={a.sources[0]?.kind === 'forge' ? t('notes.noneRead') : undefined}
        openChat={openChat}
        head={
          <>
            {title}
            {hosts.length > 1 && (
              <Chip
                value={host}
                prefix={t('box.on')}
                options={hosts.map((h) => ({ value: h, label: h }))}
                onChange={setPicked}
              />
            )}
          </>
        }
      />
    </section>
  )
}

// What needs the human: a draft to accept, a chat that asks, a failure.
function Notice({
  row: { a, state: k, why: bad },
  repos,
  again,
  openChat,
}: {
  row: AutoRow
  repos: readonly Repo[]
  again: () => void
  openChat: (host: string, s: Session) => void
}) {
  const chatButton = (host: string, s: Session, label: string) => (
    <button
      type="button"
      className="btn solid"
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
  if (!failed(k)) return null
  return (
    <div className={`au-notice ${AUTO_LOOK[k].role}`}>
      <div className="grow">
        <strong>{autoNote(k)}</strong>
        {bad?.note && <pre>{bad.note}</pre>}
      </div>
      {!botOf(a) && (
        <button
          type="button"
          className="btn solid"
          onClick={again}
        >
          <Icon name="refresh" />
          {t('auto.retry')}
        </button>
      )}
    </div>
  )
}

// An event with one run shows it whole; with more of them it opens to a line for each host and place.
function Event({
  e,
  repos,
  openChat,
}: {
  e: AutoEvent
  repos: readonly Repo[]
  openChat: (host: string, s: Session) => void
}) {
  const { word, look } = eventWord(e),
    runs = there(e.runs)
  const at = (r: HostRun) => `${r.host} / ${placeText(r.place, repos)}`
  const chat = (r: HostRun) => {
    const s = chatOf(r.host, r.session)
    return (
      s && (
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => openChat(r.host, s)}
        >
          <Icon name="messageSquare" />
          {t('auto.openChat')}
        </button>
      )
    )
  }
  const said = (r: HostRun) =>
    (r.ticket ?? r.note ?? r.unsent) && (
      <div className="au-note muted">
        <Fold>{[r.ticket, r.note, r.unsent && t('auto.unsent')].filter(Boolean).join('\n')}</Fold>
      </div>
    )
  const [one] = e.n === 1 && runs.length === 1 ? runs : [],
    item = one?.item
  const head = (
    <>
      <span className="mono">{eventTime(e)}</span>
      {item ? (
        <Link
          kind="git"
          href={item.url}
        >
          {e.by}
        </Link>
      ) : (
        <span>{e.by}</span>
      )}
      {one && <span className="muted xs trunc">{at(one)}</span>}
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
  if (one)
    return (
      <div className="au-event">
        {head}
        {chat(one)}
        {said(one)}
      </div>
    )
  return (
    <details>
      <summary className="au-event">
        <Chev />
        {head}
      </summary>
      {runs.map((r) => (
        <div
          key={`${r.host}/${r.id}`}
          className="au-run"
        >
          <span className="grow">{at(r)}</span>
          <Word k={r.look}>{runWord(r)}</Word>
          {chat(r)}
          {said(r)}
        </div>
      ))}
    </details>
  )
}

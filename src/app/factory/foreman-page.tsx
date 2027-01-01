/** @jsxImportSource react */
// The foreman's page: its one conversation about every project of every host in place of a chat, what waits for the human in
// it, the field, and the panel about it (factory/foreman-about.tsx). The questions' forms are the Factory's (factory/factory.tsx).
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { didLine, stepLabel, talkTime } from '../../client/bots/talk.ts'
import { didText } from '../../client/factory/foreman-did.ts'
import { type OffLine, offLine, offText } from '../../client/factory/foreman-feed.ts'
import { type HostTalk, keepers, type TalkRow, talkRows, useLineTalk } from '../../client/factory/line-talk.ts'
import { projectName, type ScreenProject } from '../../client/factory/screen.ts'
import { trimDollars } from '../../client/look.ts'
import { keptAnswer, useKeepAnswer } from '../../client/scope.ts'
import { dayText } from '../../client/time.ts'
import { t, tn } from '../../i18n/index.ts'
import { sameDay } from '../../lib/time.ts'
import { type FactoryLineTalk, isOffLine, type Params, placeOf, type ProjectId, type Session } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { DayLine } from '../bots/talk.tsx'
import { AskCard } from '../chat/cards.tsx'
import { PlanGlyph } from '../chat/perm-plan.tsx'
import { imeKey } from '../keys.ts'
import { Err } from '../settings/kit.tsx'
import { isRemote } from '../tauri.ts'
import { Chev, Icon } from '../ui/icons.tsx'
import { DidCard } from './did.tsx'
import type { Tok } from './floor.tsx'
import { ForemanAbout } from './foreman-about.tsx'

// title: what it is, with its project; q: what it asks, in the foreman's words where it has them; open: its whole card,
// where it has one; plain: it has no form, only its question.
type ForemanAsk = { k: string; key: string; title: string; q: string; open?: () => void }

export function ForemanPage({
  client,
  hosts,
  empty,
  card,
  rev,
  nav,
  projects,
  toks,
  asks,
  picked,
  pick,
  form,
  open,
  queueAll,
  kept,
  aside,
  notesAt,
  err,
  setUp,
  merges,
  changed,
  openChat,
}: {
  client: WsClient
  hosts: readonly string[] // the connected ones
  empty?: 'reads' | (() => void) // no line is not read yet; a function: there is none, and that opens its settings
  card: boolean // a card is open over the page: About waits under it
  rev: string // useLineTalk's
  nav?: ReactNode
  projects: readonly ScreenProject[]
  toks: readonly Tok[]
  asks: readonly ForemanAsk[]
  picked?: string // the open question's k
  pick: (k: string) => void
  form: (k: string) => ReactNode // the open question's
  open: (k: string) => void // a task's whole card
  queueAll: (x: OffLine) => unknown
  kept: ReactNode // the human's words that it kept a moment ago
  aside: ReactNode // the card open over the page
  notesAt: (p: ScreenProject) => string
  err: string
  setUp: (p: ScreenProject) => void // the project's factory settings
  merges: (p: ScreenProject) => void // where the human sets what merges without them there
  changed: () => void
  openChat: (host: string, s: Session) => void
}) {
  const [about, setAbout] = useState(false),
    lines = projects.filter((p) => p.config),
    ons = hosts.filter((h) => lines.some((p) => p.host === h)),
    talk = useLineTalk(client.call, ons, rev, changed),
    { v } = talk,
    rows = talkRows(v?.lines ?? [], toks, projects, Date.now()),
    live = toks.filter((x) => !isOffLine(placeOf(x.i))).length,
    col = useRef<HTMLDivElement>(null),
    said = v?.lines.at(-1)
  const nameOf = (p: Pick<ScreenProject, 'name' | 'host'>) => (lines.length > 1 ? projectName(lines, p) : undefined)
  const scopeOf = (id?: ProjectId) => {
    const p = projects.find((y) => y.id === id)
    return p ? `${projectName(lines, p)}.` : t('factory.chat.keep.all')
  }
  // opened: at the open question, else at the end; then at the last words, under which the questions may be many
  const shown = useRef(false),
    ready = (!!v || !lines.length) && empty !== 'reads',
    toAsk = () => col.current?.querySelector('[data-on]')?.scrollIntoView({ block: 'nearest' })
  const [picks, setPicks] = useState(0) // the questions opened from the talk: each one comes into sight
  useEffect(() => void (picks && toAsk()), [picks])
  useEffect(() => {
    if (!ready) return
    const at = shown.current ? `[data-talk="${said?.host}/${said?.id}"]` : '[data-on]'
    shown.current = true
    ;(col.current?.querySelector(at) ?? col.current?.lastElementChild)?.scrollIntoView({ block: 'nearest' })
  }, [ready, said?.host, said?.id, said?.state])
  const row = (x: TalkRow) => {
    if ('say' in x)
      return (
        <Line
          x={x.say}
          far={isRemote && !!keepers(ons, x.say).length}
          off={!v || v.off || v.spent}
          busy={talk.busy}
          again={() => void talk.ask(x.say.ask, x.say)}
          answer={(a) => {
            const p = projects.find((y) => y.id === a.project)
            if (p) (pick(`${p.host}/${p.id}/${a.key}`), setPicks((n) => n + 1))
          }}
          scope={lines.length > 1 ? scopeOf(x.say.order?.project) : ''}
          act={(a) => void talk.act(x.say, a)}
        />
      )
    if ('task' in x)
      return (
        <button
          type="button"
          className="task-row"
          data-task={x.task.x.i.key}
          onClick={() => open(x.task.x.k)}
        >
          <span className={`dot ${x.on ? 'run' : 'ok'}`} />
          <span className="grow vstack">
            <span className="trunc">{x.task.title}</span>
            <span className="xs muted trunc">{[nameOf(x.task.x.p), x.task.text].filter(Boolean).join(' · ')}</span>
          </span>
          <span className="xs muted">{x.task.cost}</span>
          <Icon name="chevronRight" />
        </button>
      )
    return (
      <details className="fac-did">
        <summary>
          <Chev />
          {[x.did.d.title, nameOf(x.did.p), didText(x.did.d).what].filter(Boolean).join(' · ')}
        </summary>
        <DidCard
          client={client}
          x={x.did}
          changed={changed}
        />
      </details>
    )
  }
  return (
    <>
      <header
        className="topbar bot-head"
        data-tauri-drag-region
      >
        {nav}
        <h1 className="title trunc">{t('foreman.name')}</h1>
        <span className="xs muted grow trunc">
          {[asks.length > 0 && t('helper.waits', { n: asks.length }), live > 0 && tn('foreman.tasks', live)]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <button
          type="button"
          className={`btn ghost sm${about ? ' on' : ''}`}
          aria-expanded={about}
          onClick={() => setAbout(!about)}
        >
          {t('foreman.about')}
        </button>
      </header>
      <div className="bot-body">
        <div className="bot-chat">
          <div className="chat">
            <div
              className="chat-col"
              ref={col}
            >
              {!rows.length && !asks.length && (
                <Empty
                  is={empty}
                  up={hosts.length > 0}
                />
              )}
              <div
                className="fac-log"
                role="log"
                aria-live="polite"
              >
                {rows.flatMap((x, n) => {
                  const was = rows[n - 1]
                  return [
                    ...(!was || !sameDay(was.ts, x.ts)
                      ? [
                          <DayLine
                            key={`${x.k}/day`}
                            ts={x.ts}
                          />,
                        ]
                      : []),
                    <div
                      key={x.k}
                      className="vstack gap-2"
                    >
                      {row(x)}
                    </div>,
                  ]
                })}
              </div>
              {kept}
              {asks.map((c) => (
                <div
                  key={c.k}
                  data-you={c.key}
                  data-on={c.k === picked || undefined}
                >
                  <AskCard
                    head={c.title}
                    aside={
                      c.open && (
                        <button
                          type="button"
                          className="btn ghost sm"
                          title={c.key}
                          onClick={c.open}
                        >
                          {t('helper.openTask')}
                        </button>
                      )
                    }
                  >
                    {c.k === picked ? (
                      <>
                        <b>{c.q}</b>
                        {form(c.k)}
                      </>
                    ) : (
                      <button
                        type="button"
                        className="fac-feed-more"
                        aria-expanded={false}
                        onClick={() => pick(c.k)}
                      >
                        <b>{c.q}</b>
                      </button>
                    )}
                  </AskCard>
                </div>
              ))}
              {offLine(toks).map((x) => (
                <AskCard
                  key={x.k}
                  head={projectName(projects, x.p)}
                  foot={
                    <button
                      type="button"
                      className="btn solid sm"
                      data-off={x.keys.join(' ')}
                      onClick={() => queueAll(x)}
                    >
                      {t('factory.feed.offAll')}
                    </button>
                  }
                >
                  <b>{offText(x)}</b>
                </AskCard>
              ))}
            </div>
          </div>
          <Say
            k="foreman"
            err={err || talk.err}
            busy={talk.busy}
            off={
              v && (v.off || v.spent) && lines.length
                ? {
                    why: v.off ? t('factory.chat.off') : t('factory.chat.spent', { usd: trimDollars(v.maxUsd) }),
                    label: t(v.off ? 'factory.chat.on' : 'factory.chat.limit'),
                    act: () => setUp(lines.find((p) => p.config?.foreman?.model !== false) ?? lines[0]!),
                  }
                : undefined
            }
            ask={talk.ask}
            can={hosts.length > 0 && !!v?.home}
          />
        </div>
        {about && !card && (
          <ForemanAbout
            {...{ client, hosts, projects: lines, notesAt, merges, changed, openChat }}
            spent={v && !v.off ? v : undefined}
          />
        )}
        {aside}
      </div>
    </>
  )
}

function Empty({ is, up }: { is?: 'reads' | (() => void); up: boolean }) {
  if (!up) return <p className="muted">{t('foreman.noHosts')}</p>
  if (typeof is !== 'function') return <p className="muted">{t(is ? 'common.loading' : 'foreman.greet')}</p>
  return (
    <div className="vstack items-start">
      <span className="muted">{t('factory.emptyHow')}</span>
      <button
        type="button"
        className="btn sm"
        onClick={is}
      >
        {t('factory.settings')}
      </button>
    </div>
  )
}

// The human's words and the foreman's answer, with the steps that it offers and an order that it may keep.
function Line({
  x,
  far,
  off,
  scope,
  busy,
  again,
  answer,
  act,
}: {
  x: HostTalk
  far: boolean // a paired device may not keep its order: it reaches another host
  off: boolean // it answers nothing now
  scope: string // whose the order is, where there are several projects
  busy: boolean
  again: () => void
  answer: (a: FactoryLineTalk['acts'][number]) => void // to the task's own question
  act: (a: Omit<Params<'factory.chat_do'>, 'id'>) => void
}) {
  const button = (label: string, go: () => void, look = '') => (
    <button
      key={label}
      type="button"
      className={`btn sm wrap${look}`}
      disabled={busy}
      onClick={go}
    >
      {label}
    </button>
  )
  return (
    <div
      className="vstack gap-snug fac-talk"
      data-talk={`${x.host}/${x.id}`}
    >
      <div className="user-wrap">
        <div className="user-msg">{x.ask}</div>
      </div>
      <div className="xs muted">{talkTime(x.ts)}</div>
      {x.state === 'asked' && <p className="muted">{t('factory.chat.wait')}</p>}
      {x.state === 'failed' && (
        <>
          <p
            className="err"
            role="alert"
          >
            {t('factory.chat.failed')}
          </p>
          {!off && <div className="hrow">{button(t('factory.chat.again'), again)}</div>}
        </>
      )}
      {x.say && <p>{x.say}</p>}
      {x.did && <p>{didLine(x.did)}</p>}
      {!!x.acts.length && (
        <div className="hrow gap-2 flex-wrap fac-steps">
          {x.acts.map(({ do: d, ...a }) =>
            d === 'open'
              ? button(t('factory.chat.open', { title: a.title }), () => answer({ do: d, ...a }))
              : button(stepLabel({ do: d, title: a.title }), () =>
                  act({ do: d, project: a.project, key: a.key, seen: a.seen }),
                ),
          )}
        </div>
      )}
      {x.order?.state === 'open' && (
        <AskCard
          head={t('factory.chat.keep.q')}
          foot={
            <>
              {far ? (
                <span className="muted grow">{t('env.onComputer')}</span>
              ) : (
                button(t('factory.chat.keep.yes'), () => act({ do: 'keep' }), ' solid')
              )}
              {button(t('factory.chat.keep.no'), () => act({ do: 'leave' }), ' ghost')}
            </>
          }
        >
          <b>{x.order.text}</b>
          <span className="muted">
            {scope && `${scope} `}
            {x.order.until
              ? t('factory.chat.keep.yesUntil', { date: dayText(x.order.until) })
              : t('factory.chat.keep.yesDoes')}
          </span>
        </AskCard>
      )}
      {x.order?.state === 'kept' && <p className="muted">{t('factory.chat.kept', { text: x.order.text })}</p>}
    </div>
  )
}

// The field: it alone holds the text, kept as the page goes.
function Say({
  k,
  err,
  busy,
  can,
  off,
  ask,
}: {
  k: string
  err: string
  busy: boolean
  can: boolean
  off?: { why: string; label: string; act: () => void } // why it answers nothing now, and where the human changes that
  ask: (text: string) => Promise<boolean>
}) {
  const [text, setText] = useState(() => keptAnswer(k)?.typed[0] ?? '')
  useKeepAnswer(k, () => (text ? { i: 0, picked: [], typed: [text] } : null))
  const none = !can || busy || !text.trim()
  const send = async () => {
    if (none) return
    if (await ask(text)) setText((x) => (x === text ? '' : x)) // what they typed meanwhile stays
  }
  return (
    <div className="composer">
      <Err e={err} />
      {off && (
        <div className="hstack gap-2">
          <span className="grow muted">{off.why}</span>
          <button
            type="button"
            className="btn sm"
            onClick={off.act}
          >
            {off.label}
          </button>
        </div>
      )}
      <form
        className="dock-comp au-task"
        onSubmit={(e) => (e.preventDefault(), void send())}
      >
        <div className="dock-main">
          <PlanGlyph />
          <textarea
            className="textarea"
            rows={2}
            aria-label={t('foreman.write')}
            placeholder={t('foreman.write')}
            maxLength={4000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !imeKey(e.nativeEvent)) (e.preventDefault(), void send())
            }}
          />
        </div>
        <div className="dock-foot">
          <span className="grp" />
          <button
            className="btn accent sm send-btn"
            disabled={none}
            title={t('chat.send')}
            aria-label={t('chat.send')}
          >
            <Icon
              name="arrowUp"
              size={14}
            />
          </button>
        </div>
      </form>
    </div>
  )
}

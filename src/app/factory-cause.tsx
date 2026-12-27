/** @jsxImportSource react */
// A repeated cause of failed reviews in the foreman's feed (FactoryCause): how often it came, the tasks that failed for
// it, the change against it and the human's answer. And the Causes tab: each cause that came back, with what was done.
import { useEffect, useState } from 'react'

import { answerCause } from '../client/factory-act.ts'
import { causeCount, causeNow, causeSince } from '../client/feed.ts'
import { msg } from '../client/store.ts'
import { locale, t } from '../i18n/index.ts'
import type { CauseMark, FactoryCause, FactoryCauseSeen, ProjectId } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { OwnWords } from './factory-foreman.tsx'
import { Err } from './settings-kit.tsx'
import { Chev } from './ui/icons.tsx'
import { Empty } from './ui/ui.tsx'

const MARKS = ['cause', 'other', 'pass'] as const satisfies readonly CauseMark[]
const Marks = ({ marks }: { marks: readonly CauseMark[] }) => (
  <div
    className="trail"
    aria-hidden
  >
    {marks.map((m, n) => (
      <i
        key={n}
        data-mark={m}
      />
    ))}
  </div>
)
const TrailKey = () => (
  <div className="trail-key meta">
    {MARKS.map((m) => (
      <span key={m}>
        <i data-mark={m} />
        {t(`factory.cause.mark.${m}`)}
      </span>
    ))}
  </div>
)
const day = (ts: number) => new Date(ts).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })

type Open = (key: string) => (() => void) | undefined // a ticket's card, if the line has it
const failsList = (fails: FactoryCause['fails'], open: Open) => (
  <ul className="fac-fails">
    {fails.map((f) => {
      const card = open(f.key)
      return (
        <li key={f.key}>
          <span className="meta">{day(f.ts)}</span>
          <div>
            {card ? (
              <button
                className="link"
                title={f.key}
                onClick={card}
              >
                {f.title}
              </button>
            ) : (
              <b title={f.key}>{f.title}</b>
            )}
            <div>{f.what}</div>
            {f.quote && (
              <details>
                <summary>
                  <Chev />
                  {t('factory.cause.quote')}
                </summary>
                <blockquote>{f.quote}</blockquote>
              </details>
            )}
          </div>
        </li>
      )
    })}
  </ul>
)

export function causeForm({
  client,
  host,
  c,
  act,
  prim,
  open,
}: {
  client: WsClient
  host: string
  c: FactoryCause
  act: (p: Promise<unknown>) => unknown
  prim: (f: () => unknown) => () => unknown
  open: Open
}) {
  const send = (a: Parameters<typeof answerCause>[3]) => {
    const p = answerCause(client.call, host, c, a)
    void act(p) // refused: the error shown aside
    return p
  }
  const { before, after } = c.trail
  return (
    <div
      className="fac-q"
      data-cause={c.id}
    >
      <b>{causeCount(c)}</b>
      <Marks marks={before} />
      {after && (
        <>
          <div className="meta">{causeSince(c)}</div>
          <Marks marks={after} />
        </>
      )}
      <TrailKey />
      {failsList(c.fails, open)}
      <div>
        <div className="xs muted">{t('factory.cause.change')}</div>
        <b>{t(`factory.cause.form.${c.form}`)}</b>
        <div>{c.change}</div>
      </div>
      <button
        className="fac-opt"
        data-best
        onClick={prim(() => send({ do: 'make' }).catch(() => {}))}
      >
        <span className="spread">
          <b>{t('factory.cause.make')}</b>
          <span className="accent">{t('factory.feed.best')}</span>
        </span>
        <span className="muted">{t(`factory.cause.make.${c.form}`)}</span>
      </button>
      <button
        className="fac-opt"
        onClick={() => void send({ do: 'decline' }).catch(() => {})}
      >
        <b>{t('factory.cause.decline')}</b>
        <span className="muted">{t('factory.cause.declineDoes')}</span>
      </button>
      <OwnWords
        k={`cause/${c.project}/${c.id}/${c.updatedAt}`}
        label={t('factory.feed.own')}
        ask={(text) => send({ do: 'ask', text })}
        wait={t('factory.cause.wait')}
      />
      <details>
        <summary>
          <Chev />
          {t('factory.cause.task')}
        </summary>
        <div className="meta warn">{t('factory.untrusted')}</div>
        <pre>{c.task}</pre>
      </details>
    </div>
  )
}

// A project's causes (factory.causes): how each stands, its trail, its failures folded. rev: read again when it changes.
export function Causes({
  client,
  host,
  project,
  rev,
  open,
  answer,
}: {
  client: WsClient
  host: string
  project: ProjectId
  rev: unknown
  open: Open
  answer: (id: number) => void // its card in the feed
}) {
  const [cs, setCs] = useState<FactoryCauseSeen[] | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let live = true
    void client.call(host, 'factory.causes', { project }).then(
      (r) => live && (setCs(r), setErr('')),
      (e) => live && setErr(msg(e)),
    )
    return () => void (live = false)
  }, [rev, host, project])
  return (
    <div className="vstack gap-3">
      <Err e={err} />
      {cs && !cs.length && <Empty>{t('factory.cause.none')}</Empty>}
      {!!cs?.length && (
        <>
          <ul className="fac-causes">
            {cs.map((c) => {
              const now = causeNow(c),
                task = c.item ? open(c.item) : undefined
              return (
                <li
                  key={c.id}
                  data-seen={c.id}
                >
                  <div className="spread">
                    <b>{c.name}</b>
                    <span className={`xs ${now.warn ? 'warn' : 'muted'}`}>{now.text}</span>
                  </div>
                  {now.done && <div className="muted">{now.done}</div>}
                  <Marks marks={c.trail.before} />
                  {c.trail.after && <Marks marks={c.trail.after} />}
                  <div className="xs muted">{causeCount(c)}</div>
                  <details>
                    <summary>
                      <Chev />
                      {t('factory.cause.fails', { n: c.fails.length })}
                    </summary>
                    {failsList(c.fails, open)}
                  </details>
                  {(c.state === 'asks' || task) && (
                    <div>
                      <button
                        className="btn sm"
                        onClick={c.state === 'asks' ? () => answer(c.id) : task}
                      >
                        {t(c.state === 'asks' ? 'factory.cause.answer' : 'factory.cause.openTask')}
                      </button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
          <TrailKey />
        </>
      )}
    </div>
  )
}

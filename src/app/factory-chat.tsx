/** @jsxImportSource react */
// The human's talk with the foreman about the whole line, under its feed: the question, the answer with its steps, and an
// order that the foreman may keep.
import { useEffect, useRef, useState } from 'react'

import { orStale } from '../client/factory-act.ts'
import { trimDollars } from '../client/lane.ts'
import { talkNow } from '../client/line-talk.ts'
import { dayText } from '../client/look.ts'
import { keptAnswer, useKeepAnswer } from '../client/scope.ts'
import { msg } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { FactoryLineTalk, Params, ProjectId, Result } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { Err } from './settings-kit.tsx'
import { Icon } from './ui/icons.tsx'
import { Chip } from './ui/menu.tsx'

type At = { host: string; id: ProjectId; name: string }
const POLL = 1500,
  DRAFT = 'factory/talk' // the words not sent yet, kept as the view changes

export function LineTalk({
  client,
  projects,
  open,
  setUp,
  changed,
}: {
  client: WsClient
  projects: readonly At[] // those with the factory on
  open: (p: At, key: string) => void // a task's own question
  setUp: (p: At) => void // the project's factory settings
  changed: () => void // the line or the foreman's memory may have changed
}) {
  const [picked, setPicked] = useState(''),
    [v, setV] = useState<{ of: string; r: Result<'factory.chat'> } | null>(null),
    [closed, setClosed] = useState<Record<string, number>>({}), // the last line that the human closed, of a project
    [text, setText] = useState(() => keptAnswer(DRAFT)?.typed[0] ?? ''),
    [missed, setMissed] = useState(0), // reads that failed in a row: each is tried again
    [busy, setBusy] = useState(false),
    [err, setErr] = useState('')
  useKeepAnswer(DRAFT, () => (text ? { i: 0, picked: [], typed: [text] } : null))
  const kOf = (x: At) => `${x.host}/${x.id}`,
    p = projects.find((x) => kOf(x) === picked) ?? projects[0],
    k = p && kOf(p),
    now = useRef(k)
  now.current = k
  const read = async (at: At) => {
    const r = await client.call(at.host, 'factory.chat', { project: at.id })
    if (now.current === kOf(at)) setV({ of: kOf(at), r })
    return r
  }
  const got = v?.of === k ? v?.r : undefined,
    waits = !!got?.lines.some((x) => x.state === 'asked')
  const load = (at: At) =>
    read(at).then(
      (r) => {
        setErr('')
        setMissed(0)
        if (waits && !r.lines.some((x) => x.state === 'asked')) changed() // the answer is in
      },
      (e) => (setErr(msg(e)), setMissed((n) => n + 1)),
    )
  useEffect(() => void (p && load(p)), [k])
  useEffect(() => {
    if (!p || !(missed || waits)) return
    const x = setTimeout(() => void load(p), POLL)
    return () => clearTimeout(x)
  }, [k, v, missed])
  if (!p || !got) return <Err e={err} />

  const run = async (f: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    setErr('')
    try {
      await f()
      await load(p)
      changed()
    } catch (e) {
      setErr(msg(e))
    } finally {
      setBusy(false)
    }
  }
  const ask = (words: string, again?: number) =>
    run(async () => {
      await client.call(p.host, 'factory.chat_ask', {
        project: p.id,
        text: words,
        ...(again !== undefined && { again }),
      })
      if (again === undefined) setText((x) => (x === words ? '' : x)) // what they typed meanwhile stays
    })
  const doIt = (x: FactoryLineTalk, a: Pick<Params<'factory.chat_do'>, 'do' | 'key'>) =>
    run(() =>
      orStale(
        client.call,
        p.host,
        { project: p.id, key: t('factory.chat.title') },
        client.call(p.host, 'factory.chat_do', { project: p.id, id: x.id, ...a }),
      ),
    )
  const lines = talkNow(got.lines).filter((x) => x.id > (closed[k!] ?? 0))
  const off = got.off || got.spent
  return (
    <>
      {!!lines.length && (
        <section
          className="fac-talk"
          aria-label={t('factory.chat.title')}
          aria-live="polite"
        >
          <div className="spread">
            <h2 className="title">{t('factory.chat.title')}</h2>
            <button
              className="icon-btn"
              aria-label={t('settings.close')}
              onClick={() => setClosed((c) => ({ ...c, [k!]: lines.at(-1)!.id }))}
            >
              <Icon name="x" />
            </button>
          </div>
          {lines.map((x) => (
            <div
              key={x.id}
              className="fac-talk"
              data-talk={x.id}
            >
              <div>
                <div className="xs muted">{t('factory.chat.you')}</div>
                <div>{x.ask}</div>
              </div>
              <div className="fac-talk-him">
                <div className="xs muted">{t('foreman.name')}</div>
                {x.state === 'asked' && <p className="muted">{t('factory.chat.wait')}</p>}
                {x.state === 'failed' && (
                  <>
                    <p
                      className="err"
                      role="alert"
                    >
                      {t('factory.chat.failed')}
                    </p>
                    {!off && (
                      <div className="hrow">
                        <button
                          className="btn sm"
                          disabled={busy}
                          onClick={() => void ask(x.ask, x.id)}
                        >
                          {t('factory.chat.again')}
                        </button>
                      </div>
                    )}
                  </>
                )}
                {x.say && <p>{x.say}</p>}
                {x.did && <p>{t(x.did.done ? 'factory.chat.did' : 'factory.chat.missed', { title: x.did.title })}</p>}
                {!!x.acts.length && (
                  <div className="hrow gap-2">
                    {x.acts.map((a) => (
                      <button
                        key={`${a.do}/${a.key}`}
                        className="btn sm"
                        disabled={busy}
                        onClick={() => (a.do === 'open' ? open(p, a.key) : void doIt(x, { do: 'first', key: a.key }))}
                      >
                        {t(a.do === 'open' ? 'factory.chat.open' : 'factory.chat.first', { title: a.title })}
                      </button>
                    ))}
                  </div>
                )}
                {x.order?.state === 'open' && (
                  <>
                    <p>{t('factory.chat.keep.q')}</p>
                    <div className="card fac-q">
                      <span className="muted">{t('factory.chat.keep.name')}</span>
                      <b>{x.order.text}</b>
                      <button
                        className="fac-opt"
                        disabled={busy}
                        onClick={() => void doIt(x, { do: 'keep' })}
                      >
                        <b>{t('factory.chat.keep.yes')}</b>
                        <span className="muted">
                          {x.order.until
                            ? t('factory.chat.keep.yesUntil', { date: dayText(x.order.until) })
                            : t('factory.chat.keep.yesDoes')}
                        </span>
                      </button>
                      <button
                        className="fac-opt"
                        disabled={busy}
                        onClick={() => void doIt(x, { do: 'leave' })}
                      >
                        <b>{t('factory.chat.keep.no')}</b>
                        <span className="muted">{t('factory.chat.keep.noDoes')}</span>
                      </button>
                    </div>
                  </>
                )}
                {x.order?.state === 'kept' && <p className="muted">{t('factory.chat.kept', { text: x.order.text })}</p>}
              </div>
            </div>
          ))}
        </section>
      )}
      <div className="fac-say">
        <Err e={err} />
        {off && (
          <div className="hstack gap-2">
            <span className="grow muted">
              {got.off ? t('factory.chat.off') : t('factory.chat.spent', { usd: trimDollars(got.maxUsd) })}
            </span>
            <button
              className="btn sm"
              onClick={() => setUp(p)}
            >
              {t(got.off ? 'factory.chat.on' : 'factory.chat.limit')}
            </button>
          </div>
        )}
        <form
          className="hrow gap-1"
          onSubmit={(e) => (e.preventDefault(), text.trim() && void ask(text))}
        >
          {projects.length > 1 && (
            <Chip
              value={k!}
              options={projects.map((x) => ({ value: kOf(x), label: x.name }))}
              onChange={setPicked}
            />
          )}
          <input
            className="input grow"
            aria-label={t('factory.chat.ask')}
            placeholder={t('factory.chat.ask')}
            maxLength={4000}
            value={text}
            disabled={off}
            onChange={(e) => setText(e.target.value)}
          />
          <button
            className="btn solid"
            disabled={off || busy || waits || !text.trim()}
          >
            {t('factory.chat.send')}
          </button>
        </form>
      </div>
    </>
  )
}

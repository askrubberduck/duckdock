/** @jsxImportSource react */
// Put a ticket on the gate: the enqueue form and its readiness card (factory.ready), and a write batch's rows.
import { useEffect, useRef, useState } from 'react'

import { readReady } from '../client/factory-reads.ts'
import { refusalText, whyLine } from '../client/lane.ts'
import { briefParts, fixesOf, fixLine, judgmentText, lineTags, position } from '../client/ready.ts'
import { state, msg } from '../client/store.ts'
import { writeEditOf, writeText } from '../client/tools.ts'
import { kindName, t, tn } from '../i18n/index.ts'
import { type FactoryItem, type FactoryReady, type FactoryReadyRow, type FactoryWrite, waitOf } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { DiffLines } from './chat-cards.tsx'
import { factRows } from './fact-list.tsx'
import type { Enqueue, Lists, SetUp } from './factory.tsx'
import { Link } from './markdown.tsx'
import { Select } from './ui/menu.tsx'

// project: "host/projectId" of a connected host's git project. The readiness card (factory.ready): a key read from the
// tracker by its host, its facts green or red with what to fix in the ticket (open blockers: what it waits for, the
// button on), the gate's judgment, the prompt the builder gets (the factory's blocks, labeled so, around the ticket's
// text, untrusted, read again as the run starts) and the line's settings. Put on the line sends the key alone
// (factory.enqueue by key), disabled while a fact is red. An epic: a row per open ticket with its facts,
// one button for the ready ones. A project whose line is not set up (by its host's list) offers its setup instead.
export function EnqueueForm({
  client,
  pre,
  lists,
  setUp,
  done,
}: {
  client: WsClient
  pre?: Enqueue
  lists: Lists
  setUp: SetUp
  done: () => void
}) {
  const opts = state.hosts
    .filter((h) => h.connected)
    .flatMap((h) => h.projects.filter((p) => p.git).map((p) => ({ v: `${h.name}/${p.id}`, h: h.name, p })))
  const [proj, setProj] = useState(opts.find((x) => x.v === `${pre?.host}/${pre?.project}`)?.v ?? opts[0]?.v ?? '')
  const [key, setKey] = useState(pre?.key ?? '')
  const [card, setCard] = useState<FactoryReady | null>(null)
  const [model, setModel] = useState('') // the human's builder model for it; blank: the kind's, the router's or the project's
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  // The project stays as picked: its host gone, nothing can be enqueued (never another project in its place). None
  // picked yet (no host was up when the form opened): the first that comes.
  const o = opts.find((x) => x.v === proj)
  const bare = (x: (typeof opts)[number]) => !!lists[x.h] && !lists[x.h]!.projects[x.p.id]?.config
  useEffect(() => void (!proj && opts[0] && setProj(opts[0].v)), [proj, opts[0]?.v])
  const asked = useRef('') // the project and key on screen: a card arriving for others is dropped
  asked.current = `${o?.v} ${key.trim().toUpperCase()}`
  // Cleared on a change at once: an answer landing before React renders it is dropped too.
  const changed = () => ((asked.current = ''), setCard(null))
  const run = (f: () => Promise<unknown>) => (
    setBusy(true),
    f()
      .then(
        () => setErr(''),
        (e) => setErr(msg(e)),
      )
      .finally(() => setBusy(false))
  )
  const check = () =>
    run(async () => {
      const at = asked.current,
        r = await readReady(client.call, o!.h, o!.p.id, key.trim().toUpperCase())
      if (asked.current === at) setCard(r)
    })
  // The ready rows, one by one, by key alone; one refused, or left at the gate not ready (a fact only enqueue checks,
  // a blocker cycle), keeps the card, with why, the rest go.
  const put = () =>
    run(async () => {
      const at = asked.current,
        failed: string[] = []
      for (const r of card!.rows.filter((x) => x.ready))
        await client
          .call(o!.h, 'factory.enqueue', { project: o!.p.id, key: r.key, ...(model.trim() && { model: model.trim() }) })
          .then(
            (x) =>
              x.items.forEach((i) => waitOf(i, 'go')?.by === 'ticket' && failed.push(`${i.key}: ${whyLine(i.why)}`)),
            (e) => failed.push(`${r.key}: ${refusalText(r.key, e)}`),
          )
      if (asked.current === at) await check()
      if (failed.length) throw new Error(failed.join('; '))
      done()
    })
  useEffect(() => void (pre?.key && o && check()), [])
  const ready = card?.rows.filter((x) => x.ready) ?? []
  const facts = (r: FactoryReadyRow) => factRows(r.facts)
  const brief = (r: FactoryReadyRow) =>
    briefParts(r).map((b) => (
      <div
        key={b.id}
        className="vstack gap-1"
        data-block={b.id}
      >
        <span className={`meta ${b.factory ? 'accent' : 'warn'}`}>{b.label}</span>
        <div className="output">
          <pre>{b.text}</pre>
        </div>
      </div>
    ))
  return (
    <form
      className="section"
      onSubmit={(e) => (e.preventDefault(), o && key.trim() && check())}
    >
      <b>{t('factory.enqueue')}</b>
      <div className="hrow flex-wrap gap-2">
        <Select
          label={t('work.project')}
          value={proj}
          onChange={(v) => (setProj(v), changed())}
          options={[
            ...(!o && proj ? [{ value: proj, label: t('factory.gone', { project: proj }) }] : []),
            ...opts.map((x) => ({
              value: x.v,
              label: `${x.p.name} · ${x.h}${bare(x) ? ` ${t('factory.notSetUpNote')}` : ''}`,
            })),
          ]}
        />
        <input
          className="input mono"
          aria-label={t('factory.key')}
          placeholder="ENG-123"
          value={key}
          onChange={(e) => (setKey(e.target.value), changed())}
        />
        <input
          className="input mono"
          aria-label={t('factory.modelField')}
          placeholder={t('factory.modelHint')}
          value={model}
          onChange={(e) => setModel(e.target.value)}
        />
        {o && bare(o) ? (
          <button
            type="button"
            className="link"
            onClick={() => setUp(o.h, o.p.id)}
          >
            {t('factory.setUpLine')}
          </button>
        ) : (
          <button
            type="submit"
            className="btn sm"
            disabled={busy || !o || !key.trim()}
          >
            {t('factory.check')}
          </button>
        )}
      </div>
      {card && (
        <div
          className="card"
          data-ready={card.key}
        >
          <div>
            <b className="mono">{card.key}</b> {card.title}
            {card.rows[0] && !card.epic && (
              <>
                {' '}
                <Link
                  className="link"
                  href={card.rows[0].url}
                  kind="git"
                  host={o?.h}
                >
                  {t('factory.openTicket')}
                </Link>
              </>
            )}
          </div>
          <div className="section-label">{t('factory.ready.title')}</div>
          {card.epic ? (
            <div className="vstack gap-1">
              <div>
                {card.rows.length ? t('factory.ready.epic', { n: card.rows.length }) : t('factory.ready.noKids')}
              </div>
              {card.rows.map((r) => (
                <details
                  key={r.key}
                  data-row={r.key}
                  data-ready={r.ready}
                >
                  <summary>
                    <b className="mono">{r.key}</b> {r.title}{' '}
                    {r.kind && <span className="badge line">{kindName(r.kind)}</span>}
                    {!r.ready && <span className="err"> · {fixesOf(r)}</span>}
                  </summary>
                  {facts(r)}
                  {brief(r)}
                </details>
              ))}
            </div>
          ) : (
            card.rows[0] && (
              <>
                {facts(card.rows[0])}
                <div className="section-label">{t('factory.ready.brief')}</div>
                <div
                  className="vstack"
                  data-brief
                >
                  {brief(card.rows[0])}
                </div>
              </>
            )
          )}
          <div>
            {card.judgments.map((j) => {
              const x = judgmentText(card, j)
              return (
                <div
                  key={j.id}
                  className="crit"
                  data-judgment={j.id}
                >
                  <b>?</b>
                  <span>{x.label}</span>
                  <span className="muted">{x.text}</span>
                </div>
              )
            })}
          </div>
          <div className="section-label">{t('factory.ready.lineTitle')}</div>
          <div className="hrow flex-wrap">
            {lineTags(card, `${o?.p.name ?? ''} · ${o?.h ?? ''}`).map((x) => (
              <span
                key={x.text}
                className={`badge line${x.warn ? ' warn' : ''}`}
              >
                {x.text}
              </span>
            ))}
            <span className="muted">{t('factory.ready.settings')}</span>
          </div>
          {!card.epic && card.rows[0] && !card.rows[0].ready && (
            <div
              className="err"
              role="status"
            >
              {fixLine(card.rows[0])}
            </div>
          )}
          <div className="hrow flex-wrap gap-2">
            <span className="muted">{position(card)}</span>
            <button
              type="button"
              className="btn solid sm"
              disabled={busy || !o || bare(o) || !ready.length}
              onClick={put}
            >
              {card.epic ? t('factory.ready.putAll', { n: ready.length }) : t('factory.enqueue')}
            </button>
          </div>
        </div>
      )}
      {err && (
        <div
          className="err"
          role="alert"
        >
          {err}
        </div>
      )}
    </form>
  )
}

// A row's flip from its default, as the human set it against its changed mark: n, or -n-1 while changed. A row that
// turns changed or back loses the flip, so a write the human unchecked is never checked by the mark.
export const flipId = (w: Pick<FactoryWrite, 'changed'>, n: number) => (w.changed ? -n - 1 : n)
// A write batch at the gate (FactoryWrite rows), as the design's tab 3: each row its op, its ticket and parts, an edit's
// diff against the ticket as proposed, any other agent text quoted as untrusted; checked unless the human unchecked it,
// a row changed in the tracker since its proposal unchecked unless the human checks it (applied to the ticket as it is now).
export function WriteRows({
  ws,
  off,
  toggle,
}: {
  ws: NonNullable<FactoryItem['writes']>
  off: number[]
  toggle: (n: number) => void
}) {
  return (
    <div data-writes>
      {ws.map((w, n) => {
        const ed = writeEditOf(w),
          x = writeText(w),
          id = flipId(w, n)
        return (
          <div
            key={n}
            className="crit"
            data-row={n}
            data-changed={w.changed ? '' : undefined}
          >
            <span className="meta">{n + 1}</span>
            <b className="mono">{w.op}</b>
            <div className={`vstack gap-1 grow${w.changed ? ' faint' : ''}`}>
              <span className="mono">{x.target}</span>
              {ed ? (
                <>
                  {ed.title !== undefined && <div>{t('ap.ticketTitle', { was: ed.was, now: ed.title })}</div>}
                  {ed.body && <DiffLines ch={ed.body} />}
                  {ed.folded > 0 && <div className="muted">{tn('ap.ticketFolded', ed.folded)}</div>}
                </>
              ) : (
                x.text && (
                  <>
                    <span className="meta warn">{t('factory.writes.untrusted')}</span>
                    <div className="output">
                      <pre>{x.text}</pre>
                    </div>
                  </>
                )
              )}
              <div className="muted">{w.changed ? t('factory.writes.changed') : w.why}</div>
            </div>
            <input
              className="cb"
              type="checkbox"
              aria-label={t('factory.writes.row', { n: n + 1 })}
              checked={!w.changed !== off.includes(id)}
              onChange={() => toggle(id)}
            />
          </div>
        )
      })}
    </div>
  )
}

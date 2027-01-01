/** @jsxImportSource react */
// The Factory page's two blocks: a card of what needs the human, and a task's row.
import type { ReactNode } from 'react'

import type { ItemDraft } from '../../client/domains/answers.ts'
import { itemWorkspace } from '../../client/factory/lane.ts'
import { type PageAct, type PageNeed, type PageRow, releaseNotes } from '../../client/factory/page.ts'
import { picksOf, pickGate } from '../../client/scope.ts'
import { fmtTime } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import type { WsClient } from '../app-types.ts'
import { Markdown } from '../chat/markdown.tsx'
import { Elapsed } from '../ui/elapsed.tsx'
import type { Anchor } from '../ui/menu.tsx'
import { IconButton } from '../ui/ui.tsx'
import { Details, TaskDiff } from './details.tsx'
import { OwnWords } from './foreman.tsx'
import { WriteRows } from './writes.tsx'

type Of = { k: string; menu: PageAct[]; ask?: string; i?: { run: number } }
// Whose words are typed: this question's, or this run's of a task.
export const askOf = (x: Of) => x.ask ?? `run/${x.i?.run}`
type Model = {
  client: WsClient
  busy: ReadonlySet<string> // whose presses are under way
  saying: { k: string; ask: string; act: PageAct } | null // whose words the human types
  open: boolean // its details
  drafts: Record<string, ItemDraft>
}
export type TaskActs<T extends Of> = {
  press: (x: T, a: PageAct) => void
  say: (x: T, a: PageAct, words: string) => Promise<unknown>
  toggle: (k: string) => void
  more: (x: T, at: Anchor) => void
  changed: () => void
}

const dots = <T extends Of>(x: T, a: TaskActs<T>) =>
  x.menu.length > 0 ? (
    <IconButton
      icon="more"
      label={t('factory.page.more')}
      aria-haspopup="menu"
      data-more={x.k}
      onClick={(e) => a.more(x, e.currentTarget.getBoundingClientRect())}
    />
  ) : (
    <span />
  )
const words = <T extends Of>(x: T, act: PageAct, a: TaskActs<T>, focus: boolean) => (
  <div className="fp-words">
    <OwnWords
      key={`${askOf(x)}/${act.id}`}
      k={`factory/${x.k}/${askOf(x)}/${act.id}`}
      label={act.words!.label}
      bare={!act.words!.needed}
      focus={focus}
      ask={(text) => a.say(x, act, text)}
    />
  </div>
)
const saying = <T extends Of>(x: T, m: Model, a: TaskActs<T>) =>
  m.saying?.k === x.k && m.saying.ask === askOf(x) && words(x, m.saying.act, a, true)

// What there is to read before the press: the release's contents, or the task's document, its changes and its details.
function detail(n: PageNeed, m: Model, a: TaskActs<PageNeed>): { label: string; body: () => ReactNode } | null {
  const { p, i } = n
  if (n.detail === 'release')
    return {
      label: t('factory.page.contents'),
      body: () => (
        <ul className="fp-notes">
          {releaseNotes(p!).map((x, k) => (
            <li key={k}>{x}</li>
          ))}
        </ul>
      ),
    }
  if (!i) return null
  const doc = n.detail === 'doc' && i.result,
    ws = n.detail === 'changes' && itemWorkspace(p!.host, i)?.id
  return {
    label: t(doc ? 'factory.page.document' : ws ? 'factory.page.changes' : 'factory.page.details'),
    body: () => (
      <>
        {doc && (
          <div className="fac-doc">
            <Markdown text={doc} />
          </div>
        )}
        <Details
          client={m.client}
          x={{ k: n.k, p: p!, i }}
          changed={a.changed}
        />
        {ws && (
          <TaskDiff
            client={m.client}
            host={p!.host}
            ws={ws}
          />
        )}
      </>
    ),
  }
}

export function needCard(n: PageNeed, m: Model, a: TaskActs<PageNeed>) {
  const { i } = n,
    busy = m.busy.has(n.k),
    d = detail(n, m, a)
  return (
    <article
      key={n.k}
      className="fp-need"
      data-need={i?.key ?? n.k}
      data-k={n.k}
      aria-label={n.q}
    >
      <div className="fp-from">
        <span className="trunc">{[n.from, n.title].filter(Boolean).join(' · ')}</span>
        {dots(n, a)}
      </div>
      <h3>{n.q}</h3>
      {n.why && <p className="muted">{n.why}</p>}
      {i?.writes && (
        <WriteRows
          ws={i.writes}
          off={picksOf(m.drafts[n.k], i.run).off ?? []}
          toggle={(x) => {
            const off = picksOf(m.drafts[n.k], i.run).off ?? []
            pickGate(n.k, i.run, { off: off.includes(x) ? off.filter((y) => y !== x) : [...off, x] })
          }}
        />
      )}
      {(n.answers.length > 0 || n.own) && (
        <div className="fp-opts">
          {n.answers.map((x, k) => (
            <button
              key={x.id}
              type="button"
              disabled={busy}
              onClick={() => a.press(n, x)}
            >
              <span
                className="fp-n"
                aria-hidden
              >
                {k + 1}
              </span>
              <span>
                {x.label}
                {x.tip && <span className="fp-proof">{x.tip}</span>}
              </span>
            </button>
          ))}
          {n.own && words(n, n.own, a, false)}
        </div>
      )}
      {(n.acts.length > 0 || d) && (
        <div className="fp-acts">
          {n.acts.map((x) => (
            <button
              key={x.id}
              type="button"
              className={`btn${x.main ? ' accent' : ''}`}
              title={x.tip}
              disabled={busy}
              aria-expanded={x.words ? m.saying?.k === n.k && m.saying.act.id === x.id : undefined}
              onClick={() => a.press(n, x)}
            >
              {x.label}
            </button>
          ))}
          {d && (
            <button
              type="button"
              className="btn ghost"
              aria-expanded={m.open}
              onClick={() => a.toggle(n.k)}
            >
              {d.label}
            </button>
          )}
        </div>
      )}
      {saying(n, m, a)}
      {d && m.open && <div className="fp-more">{d.body()}</div>}
    </article>
  )
}

export function taskRow(x: PageRow, m: Model, a: TaskActs<PageRow>) {
  return (
    <div
      key={x.k}
      className={`fp-row${x.act ? ' fp-off' : ''}`}
      data-task={x.i.key}
      data-k={x.k}
    >
      <div className="fp-line">
        <button
          type="button"
          className="fp-open"
          aria-expanded={m.open}
          onClick={() => a.toggle(x.k)}
        >
          <span className="fp-t trunc">{x.title}</span>
          <span className={`fp-s${x.act ? '' : ' trunc'}`}>{[x.from, x.say].filter(Boolean).join(' · ')}</span>
        </button>
        <span className="fp-at">
          {x.run !== undefined && (
            <>
              <span className="dot ok running" />
              <Elapsed
                from={x.run}
                short
              />
            </>
          )}
          {x.at !== undefined && fmtTime(x.at)}
          {x.act && (
            <button
              type="button"
              className="btn sm"
              disabled={m.busy.has(x.k)}
              onClick={() => a.press(x, x.act!)}
            >
              {x.act.label}
            </button>
          )}
        </span>
        {dots(x, a)}
      </div>
      {saying(x, m, a)}
      {m.open && (
        <Details
          client={m.client}
          x={x}
          changed={a.changed}
        />
      )}
    </div>
  )
}

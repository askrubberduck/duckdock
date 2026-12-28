/** @jsxImportSource react */
// The foreman's advice on what an item waits for: what it advises and why; a park's one main button, the other acts in a menu.
import { useRef, useState, type ReactNode } from 'react'

import { doesOf, type Foreman } from '../client/foreman.ts'
import { resolveLabel, type PlainAct } from '../client/lane.ts'
import { dropAnswer, keptAnswer, useKeepAnswer } from '../client/scope.ts'
import { t } from '../i18n/index.ts'
import { type FactoryAct, type FactoryItem, needOf, waitOf } from '../protocol.ts'
import { AskCard } from './chat-cards.tsx'
import { Opinions, Said } from './factory-views.tsx'
import { Chev, Icon } from './ui/icons.tsx'
import { MenuButton, Select } from './ui/menu.tsx'

// A form's unsent words, kept by its stop: the feed and the ticket card hand the form to each other.
const draftKey = (i: FactoryItem, what: string) => `foreman/${i.project}/${i.key}/${needOf(i)?.id}/${what}`

// The human's word to the foreman: a question, or what to do otherwise. Refused: the text stays.
export function AskForeman({
  i,
  ask,
  label = t('foreman.ask'),
  draft = 'ask',
}: {
  i: FactoryItem
  ask: (text: string) => Promise<unknown>
  label?: string
  draft?: string // whose words they are: a draft to one never goes to another
}) {
  return (
    <OwnWords
      k={draftKey(i, draft)}
      label={label}
      ask={ask}
    />
  )
}
// The human's own words, one line; k: whose draft it is; wait: what the send waits for, said while it runs.
export function OwnWords({
  k,
  label,
  ask,
  wait,
}: {
  k: string
  label: string
  ask: (text: string) => Promise<unknown>
  wait?: string
}) {
  const [text, setText] = useState(() => keptAnswer(k)?.typed[0] ?? ''),
    [busy, setBusy] = useState(false)
  useKeepAnswer(k, () => (text ? { i: 0, picked: [], typed: [text] } : null))
  const send = () => {
    if (!text.trim() || busy) return
    setBusy(true)
    ask(text)
      .then(
        () => (setText(''), dropAnswer(k)),
        () => {},
      )
      .finally(() => setBusy(false))
  }
  return (
    <form
      className="hrow gap-1"
      onSubmit={(e) => (e.preventDefault(), send())}
    >
      <input
        className="input grow"
        aria-label={label}
        placeholder={label}
        maxLength={4000}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button
        className="btn sm"
        disabled={busy || !text.trim()}
      >
        {t('foreman.send')}
      </button>
      {busy && wait && <span className="meta">{wait}</span>}
    </form>
  )
}

type SendAmend = (a: Extract<FactoryAct, { do: 'amend' }>) => unknown
// A criterion of the task's own in new words. draft: the foreman's.
function AmendForm({
  i,
  draft,
  send,
  prim = (f) => f,
}: {
  i: FactoryItem
  draft?: Foreman['amend']
  send: SendAmend
  prim?: (f: () => unknown) => () => unknown
}) {
  const xs = waitOf(i, 'hold')?.criteria ?? [],
    failed = (i.verdict?.criteria ?? []).filter((x) => !x.pass).map((x) => x.text),
    k = draftKey(i, `amend/${draft?.to ?? ''}`),
    kept = useRef(keptAnswer(k)?.typed).current,
    first = draft?.id ?? (xs.find((x) => failed.includes(x.text)) ?? xs[0])?.id ?? '',
    [id, setId] = useState(kept?.[0] ?? first),
    from = xs.find((x) => x.id === id)?.text ?? '',
    [text, setText] = useState(kept?.[1] ?? draft?.to ?? from),
    [busy, setBusy] = useState(false),
    to = text.trim(),
    off = busy || !to || to === from
  useKeepAnswer(k, () =>
    id === first && text === (draft?.to ?? from) ? null : { i: 0, picked: [], typed: [id, text] },
  )
  const go = async () => {
    if (off) return
    setBusy(true)
    try {
      await send({ do: 'amend', criterion: id, to })
    } catch {
      // said by the caller; the text stays
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="fac-amend">
      {xs.length > 1 && (
        <Select
          label={t('factory.criterion')}
          value={id}
          options={xs.map((x) => ({ value: x.id, label: `${x.id}: ${x.text}` }))}
          onChange={(x) => (setId(x), setText(x === draft?.id ? draft.to : (xs.find((y) => y.id === x)?.text ?? '')))}
        />
      )}
      <textarea
        className="input"
        aria-label={t('factory.amendTo', { id })}
        maxLength={1000}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {to !== from && <div className="xs muted">{t('factory.amendWas', { text: from })}</div>}
      <button
        className="btn sm solid"
        disabled={off}
        onClick={prim(go)}
      >
        {t('factory.amendGo')}
      </button>
    </div>
  )
}
// The act's button among others, its form in its place once pressed.
export function AmendAct({ i, send }: { i: FactoryItem; send: SendAmend }) {
  const [open, setOpen] = useState(false)
  return open ? (
    <AmendForm
      i={i}
      send={send}
    />
  ) : (
    <button
      className="btn sm"
      title={t('factory.amendTip')}
      onClick={() => setOpen(true)}
    >
      {t('factory.amend')}
    </button>
  )
}

// go: an act pressed; amend: a criterion's new words sent; note: the field for the builder's note, shown with rework; ask: the human's word to it.
export function ForemanCard({
  f,
  i,
  go,
  amend,
  prim,
  note,
  ask,
}: {
  f: Foreman
  i: FactoryItem
  go: (a: PlainAct) => unknown
  amend: SendAmend
  prim: (f: () => unknown) => () => unknown
  note: ReactNode
  ask: (text: string) => Promise<unknown>
}) {
  // another wait than a park: its own form has the buttons
  const { act } = f,
    [writing, setWriting] = useState<'rework' | 'amend' | null>(null), // picked over the advice: its words first
    main = writing ?? act // the shortcut's too
  const field = f.asks && (
    <AskForeman
      i={i}
      ask={ask}
    />
  )
  if (f.tone === 'muted' && !f.talk.length)
    return (
      <>
        <div
          className="muted"
          data-foreman
        >
          {f.head}
        </div>
        <Said v={f.views} />
        {f.views && !f.views.open && <Opinions v={f.views} />}
        {field}
      </>
    )
  return (
    <AskCard
      head={<b>{f.head}</b>}
      label={f.head}
      className="fac-foreman"
      foot={
        <>
          {act && main && (
            <>
              {main === 'rework' && note}
              {main === 'amend' ? (
                <AmendForm
                  i={i}
                  draft={f.amend}
                  send={amend}
                  prim={prim}
                />
              ) : (
                <button
                  className="btn sm solid"
                  onClick={prim(() => go(main))}
                >
                  {resolveLabel(i, main)}
                </button>
              )}
              {main !== act && (
                <button
                  className="btn sm"
                  onClick={() => (act === 'amend' ? setWriting(null) : go(act))}
                >
                  {resolveLabel(i, act)}
                </button>
              )}
              {f.rest.length > 0 && (
                <MenuButton
                  className="btn sm"
                  items={() =>
                    f.rest.map((a) => ({
                      label: resolveLabel(i, a),
                      danger: a === 'drop',
                      act: () => (a === 'rework' || a === 'amend' ? setWriting(a) : void go(a)),
                    }))
                  }
                >
                  {t('foreman.other')}
                  <Icon name="chevronDown" />
                </MenuButton>
              )}
            </>
          )}
          {field}
        </>
      }
    >
      {f.guard && <b>{f.guard}</b>}
      {f.reason && <div>{f.reason}</div>}
      {f.missing && <div>{f.missing}</div>}
      <Said v={f.views} />
      {(f.quotes.length > 0 || f.cost || f.views) && (
        <details>
          <summary>
            <Chev />
            {t('foreman.basis')}
          </summary>
          {f.quotes.map((q, n) => (
            <blockquote key={n}>
              <span className="xs muted">{q.who}</span>
              <div>{q.text}</div>
            </blockquote>
          ))}
          {f.views && !f.views.open && <Opinions v={f.views} />}
          {f.views?.cost && <div className="xs muted">{f.views.cost}</div>}
          {f.cost && <div className="xs muted">{f.cost}</div>}
        </details>
      )}
      {f.talk.map((x, n) => (
        <div
          key={n}
          className="fac-said"
        >
          <span className="xs muted">{x.who}</span>
          <div>{x.text}</div>
        </div>
      ))}
      {main ? <div className="xs muted">{doesOf(i, main)}</div> : f.does && <div className="xs muted">{f.does}</div>}
    </AskCard>
  )
}

// The card with the note's field of its own, where the screen keeps no notes (a ticket's page).
export function ForemanNeed({
  f,
  i,
  send,
  resolve,
  ask,
}: Pick<Parameters<typeof ForemanCard>[0], 'f' | 'i' | 'ask'> & {
  send: (a: FactoryAct) => unknown
  resolve: (a: Exclude<PlainAct, 'rework'>) => unknown
}) {
  const [note, setNote] = useState(f.note ?? '')
  return (
    <ForemanCard
      f={f}
      i={i}
      ask={ask}
      amend={send}
      prim={(go) => go}
      go={(a) => (a === 'rework' ? send({ do: a, ...(note.trim() && { note: note.trim() }) }) : resolve(a))}
      note={
        <textarea
          className="input"
          aria-label={t('factory.reworkNote')}
          placeholder={t('factory.reworkNote')}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      }
    />
  )
}

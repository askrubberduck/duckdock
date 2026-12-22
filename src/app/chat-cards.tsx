/** @jsxImportSource react */
// The cards a chat, the Factory and the Work page share: an ask, a document, a reviewer's verdict, a dispute, a
// line agent's question, a state pip, the spend, and an edit's diff lines.
import { Fragment, type KeyboardEvent, type ReactNode, useContext, useRef, useState, createContext } from 'react'

import { CRITERION_LOOK, DISPUTE_GLYPH, placeLook, placeWord, type Role } from '../client/look.ts'
import { keptAnswer, useKeepAnswer } from '../client/scope.ts'
import { type Change, changeAt } from '../client/tools.ts'
import { t } from '../i18n/index.ts'
import type { AskOption, Place } from '../protocol.ts'
import type { PermissionRule } from '../settings-schema.ts'
import { imeKey } from './keys.ts'
import { Markdown, PathText } from './markdown.tsx'

export const DiffLines = ({ ch }: { ch: Change }) => {
  const w = String(Math.max(0, ...ch.lines.map((l) => l.n))).length
  return (
    <pre className="log diff">
      {ch.lines.map((l, i) => (
        <div
          key={i}
          className={l.k === '+' ? 'add' : l.k === '-' ? 'del' : undefined}
        >
          {l.n ? String(l.n).padStart(w) : ' '.repeat(w)} {l.k} {l.s}
        </div>
      ))}
      {ch.capped && <div className="muted">… {t('tool.capped')}</div>}
    </pre>
  )
}

// A step's change: several files each under its path:line, one file as its lines.
export const FileDiffs = ({ ch }: { ch: Change }) =>
  ch.files ? (
    <>
      {ch.files.map((f, i) => (
        <Fragment key={i}>
          <div className="meta">{changeAt(f)}</div>
          <DiffLines ch={f} />
        </Fragment>
      ))}
    </>
  ) : (
    <DiffLines ch={ch} />
  )

// The one card of a fact that asks the human or tells of an agent's act, in the chat and on the Factory's screens alike
// (DD-55): an approval, a question, a dispute, a document or decision to accept. Accent while it waits for the human,
// muted (done) once closed or when it only reports. head: its title line, aside beside it; foot: its actions (each
// screen's own); label: its region's name (default head).
export function AskCard({
  head,
  aside,
  done,
  className,
  label,
  foot,
  children,
}: {
  head: ReactNode
  aside?: ReactNode
  done?: boolean
  className?: string
  label?: string
  foot?: ReactNode
  children?: ReactNode
}) {
  return (
    <div
      className={['decision', className, done && 'settled'].filter(Boolean).join(' ')}
      role="region"
      aria-label={label ?? (typeof head === 'string' ? head : undefined)}
    >
      <div className="decision-head">
        <span className="decision-title grow">{head}</span>
        {aside}
      </div>
      {children}
      {foot && <div className="decision-actions">{foot}</div>}
    </div>
  )
}

// A line agent's document for the human to accept (delivered) or see (a role's report), in the chat's lane, on Needs
// you and on the ticket page alike: its head (each screen's: the title, or why it waits), the document (untrusted:
// shown as markdown, never run), the screen's actions. doc: none yet, the head alone.
export const DocCard = ({ head, doc, foot }: { head: ReactNode; doc?: string | null; foot?: ReactNode }) => (
  <AskCard
    head={head}
    foot={foot}
    className="fac-doc-card"
  >
    {doc && (
      <div>
        <span className="fac-untrusted">{t('factory.doc')}</span>
        <div className="fac-doc">
          <Markdown text={doc} />
        </div>
      </div>
    )}
  </AskCard>
)

// An item's place as its badge: look.ts placeLook's glyph and role, placeWord.
export const roleClass = (r: Role) => (r.startsWith('gh-') ? `pr-badge ${r}` : r === 'muted' ? '' : r)

export const StatePip = ({ state }: { state: Place }) => (
  <span
    className={`badge fac-state ${roleClass(placeLook(state).role)}`}
    data-state={state}
  >
    {placeLook(state).glyph} {placeWord(state)}
  </span>
)

// A question's option: its label, then its description.
export const OptText = ({ o }: { o: { label: string; description?: string } }) => (
  <span className="vstack gap-1">
    <b>
      <PathText s={o.label} />
    </b>
    {o.description && (
      <span className="xs muted">
        <PathText s={o.description} />
      </span>
    )}
  </span>
)

// A review's verdict: its score, who reviewed, each criterion (its text when known) with its evidence, and the
// notes (the reviewer's text, untrusted: shown, never run). In the reviewer's chat (its factory_verdict) and on the
// Factory's card and Needs you alike; open: unfolded.
export function Verdict({
  criteria,
  notes,
  by,
  open,
}: {
  criteria: { id: string; text?: string; pass: boolean; evidence: string }[]
  notes: string
  by?: string
  open?: boolean
}) {
  const k = criteria.filter((c) => c.pass).length,
    pass = k === criteria.length,
    mark = CRITERION_LOOK[pass ? 'pass' : 'fail']
  return (
    <details
      className="fac-verdict"
      data-verdict={`${k}/${criteria.length}`}
      data-pass={pass}
      open={open}
    >
      <summary>
        <b className={mark.role}>{mark.glyph}</b> {t('factory.verdict', { k, n: criteria.length })}
        {by && <span className="muted"> · {t('factory.reviewedBy', { who: by })}</span>}
      </summary>
      <ul>
        {criteria.map((c) => {
          const m = CRITERION_LOOK[c.pass ? 'pass' : 'fail']
          return (
            <li
              key={c.id}
              data-pass={c.pass}
            >
              <b className={m.role}>{m.glyph}</b> {c.text ?? c.id}
              {c.evidence && <pre>{c.evidence}</pre>}
            </li>
          )
        })}
      </ul>
      {notes.trim() && <pre>{notes}</pre>}
    </details>
  )
}

// A builder's dispute of a criterion: which (its text when known), its why and the reviewer's evidence (agents'
// text, untrusted). In the builder's chat (its factory_dispute) and in Needs you, where foot is the human's keep or drop;
// live: it waits for the human.
export function Dispute({
  criterion,
  text,
  why,
  evidence,
  live,
  foot,
}: {
  criterion: string
  text?: string
  why: string
  evidence?: string
  live?: boolean
  foot?: ReactNode
}) {
  return (
    <AskCard
      className="fac-dispute"
      done={!live}
      label={t('factory.disputes', { id: criterion })}
      foot={foot}
      head={`${DISPUTE_GLYPH} ${text === undefined ? t('factory.disputes', { id: criterion }) : t('factory.dispute', { id: criterion, text })}`}
    >
      <div>
        <span className="fac-untrusted">{t('factory.why')}</span>
        <pre>{why}</pre>
      </div>
      {evidence !== undefined && (
        <div>
          <span className="fac-untrusted">{t('factory.evidence')}</span>
          <pre>{evidence}</pre>
        </div>
      )}
    </AskCard>
  )
}

// A factory line builder's question (factory_ask), in its chat and in the Factory's Needs you alike, as the agent's
// questions' card: whom it asks, its text (the agent's: untrusted) and, while it asks the human (answer), the answer
// field; then the answer sent or come (an agent's: untrusted). live: still open. One send at a time: the field is shut
// while it is under way, empty after it. prim: the send handed to the Factory's ⌘↵. options: the builder's choices, as
// a question card's rows (1–9 pick): a pick sends its label, the typed answer stands in for it.
export function LineQuestion({
  to,
  question,
  options = [],
  unanswered,
  product,
  live,
  answer,
  sent,
  reply,
  prim,
  draft = '',
  advice,
  wait,
}: {
  to: string
  wait?: string // its wait's id: an unsent answer is kept by it, never shown on another item's same question
  question: string
  options?: AskOption[]
  unanswered?: string
  product?: boolean
  live?: boolean
  answer?: (text: string) => unknown
  sent?: boolean
  reply?: { by: string; text: string; product?: true }
  prim?: (send: () => unknown) => unknown
  draft?: string // the foreman's answer, till the human writes: an option's label picks it
  advice?: string // its line, where no card of its own stands beside
}) {
  const off = useContext(HostDown)
  const k = `${to}/${wait ?? question}`,
    kept = useRef(keptAnswer(k)).current,
    of = options.findIndex((o) => o.label === draft)
  const [text, setText] = useState(kept ? (kept.typed[0] ?? '') : of < 0 ? draft : ''),
    [picked, setPicked] = useState<number | null>(kept ? (kept.picked[0]?.[0] ?? null) : of < 0 ? null : of),
    [busy, setBusy] = useState(false),
    gone = useRef(false) // sent: its empty field is no clearing
  useKeepAnswer(k, () =>
    // a draft cleared is kept too: it never comes back by itself
    answer
    && !busy
    && !gone.current
    && (draft || text || picked != null)
    && !(of < 0 ? picked == null && text === draft : picked === of)
      ? { i: 0, picked: [picked == null ? [] : [picked]], typed: [text] }
      : null,
  )
  const shut = off || busy,
    value = picked != null ? options[picked]!.label : text.trim()
  const send = () => {
    if (shut || !value || !answer) return
    setBusy(true)
    void Promise.resolve(answer(value))
      .then(
        () => ((gone.current = true), setText(''), setPicked(null)),
        () => {},
      )
      .finally(() => setBusy(false))
  }
  const pick = (k: number) => !shut && answer && k < options.length && (setPicked(k), setText(''))
  const latest = useRef(send),
    fire = useRef(() => latest.current()).current // ⌘↵'s: this render's send
  latest.current = send
  if (answer) prim?.(fire)
  const Field = draft && of < 0 ? 'textarea' : 'input' // a draft is read before it goes: whole
  const who = product ? t('factory.theProduct') : to === 'human' ? t('factory.human') : to
  return (
    <AskCard
      className="q-card line-q"
      done={!live}
      label={question}
      head={t(answer ? 'factory.asksTo' : 'factory.asked', { to: who })}
      aside={unanswered && <span className="muted">{t('factory.unanswered', { role: unanswered })}</span>}
      foot={
        answer && (
          <>
            <button
              className="btn solid sm"
              disabled={shut || !value}
              onClick={send}
            >
              {t('factory.answer')}
              <kbd>↵</kbd>
            </button>
          </>
        )
      }
    >
      <div>
        <span className="fac-untrusted">{t('factory.question')}</span>
        <b>
          <PathText s={question} />
        </b>
      </div>
      {(answer || options.length > 0) && (
        <div
          className="vstack gap-snug"
          role="radiogroup"
          aria-label={question}
          onKeyDown={(e) =>
            !['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)
            && /^[1-9]$/.test(e.key)
            && (e.preventDefault(), pick(+e.key - 1))
          }
        >
          {options.map((o, k) => (
            <button
              key={k}
              className={`q-opt${picked === k ? ' on' : ''}`}
              role="radio"
              aria-checked={picked === k}
              disabled={shut || !answer}
              onClick={() => pick(k)}
            >
              <span className="q-key">{answer && k < 9 && k + 1}</span>
              <OptText o={o} />
            </button>
          ))}
          {answer && (
            <label
              className={`q-opt${options.length > 0 && text.trim() ? ' on' : ''}`}
              aria-checked={options.length > 0 ? !!text.trim() : undefined}
            >
              <span className="q-key">{options.length < 9 && options.length + 1}</span>
              <Field
                className="input sm grow"
                aria-label={t('factory.answerField')}
                placeholder={t('factory.answerField')}
                value={text}
                disabled={shut}
                autoComplete="off"
                onChange={(e: { target: { value: string } }) => (setText(e.target.value), setPicked(null))}
                onKeyDown={(e: KeyboardEvent<HTMLElement>) =>
                  e.key === 'Enter' && !e.shiftKey && !imeKey(e.nativeEvent) && (e.preventDefault(), send())
                }
              />
            </label>
          )}
        </div>
      )}
      {advice && <div className="muted">{advice}</div>}
      {sent && <span className="muted">{t('factory.answerSent')}</span>}
      {reply && (
        <div>
          {reply.by === 'human' ? (
            <span className="muted">{t('factory.yourAnswer')}</span>
          ) : (
            <span className="fac-untrusted">
              {t('factory.answerOf', { by: reply.product ? `${reply.by} (${t('factory.theProduct')})` : reply.by })}
            </span>
          )}
          <div className="quote">{reply.text}</div>
        </div>
      )}
    </AskCard>
  )
}

// The chat's host is disconnected: an answer could not reach it (main.tsx says so above the chat).
export const HostDown = createContext(false)
// "Always…" on an approval: saves r to the chat's host's rules (panes/chat.tsx provides it); none: no button.
export const SaveRule = createContext<((r: PermissionRule) => Promise<unknown>) | undefined>(undefined)

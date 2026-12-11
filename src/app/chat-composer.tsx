/** @jsxImportSource react */
// What sits over the composer: the approval strip (an ask's preview and its buttons, a plan's), the question card and
// the todo strip.
import { Fragment, type KeyboardEvent, useContext, useEffect, useRef, useState } from 'react'

import type { HandoffAt } from '../client/handoff.ts'
import { alwaysDraft, alwaysWords, firstCut, reviewText, ruleOf, type RuleDraft } from '../client/rules-edit.ts'
import { keptAnswer, useKeepAnswer } from '../client/scope.ts'
import { currentTodo, TODO_GLYPH, todoCount } from '../client/steps.ts'
import {
  approvalQuestion,
  askChanges,
  askNetwork,
  askWhat,
  alwaysOf,
  ANSWER_KEY,
  answersOf,
  type Answer,
  type PlanAct,
  planOf,
  ticketEditOf,
} from '../client/tools.ts'
import type { Ev, Tool } from '../client/transcript.ts'
import { t, tn } from '../i18n/index.ts'
import { type TodoItem } from '../protocol.ts'
import type { RuleDecision } from '../rules.ts'
import type { PermissionRule } from '../settings-schema.ts'
import { DiffLines, HostDown, SaveRule } from './chat-cards.tsx'
import type { ForkAt } from './chat.tsx'
import { placeMenu } from './items/turn.tsx'
import { imeKey } from './keys.ts'
import { FileLink, PathText } from './markdown.tsx'
import { touch } from './phone.tsx'
import { useSave } from './settings-kit.tsx'
import { RuleEditor } from './settings-permissions.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'
import { Fold } from './ui/ui.tsx'

type Ask = Ev<'approval_request'>

export const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

// What an approval would do: its file changes as diffs, a command wrapped, anything else as its input (a long one folded,
// a click opens it); then the agent's reason and a wider grant.
function AskPreview({ ask }: { ask: Ask }) {
  const o = (ask.input && typeof ask.input === 'object' ? ask.input : {}) as Record<string, unknown>
  const chs = askChanges(ask.tool, ask.input),
    what = askWhat(ask.input, ask.tool),
    ed = ticketEditOf(ask)
  if (ed)
    return (
      // a ticket_edit: its title before and after, its description's diff
      <>
        {ed.title !== undefined && <div className="small">{t('ap.ticketTitle', { was: ed.was, now: ed.title })}</div>}
        {ed.body && (
          <>
            <div className="ask-path mono small">{`${ed.body.path} · +${ed.body.add} −${ed.body.del}`}</div>
            <Fold>
              <DiffLines ch={ed.body} />
            </Fold>
            {ed.folded > 0 && <div className="dim small">{tn('ap.ticketFolded', ed.folded)}</div>}
          </>
        )}
        {ed.title === undefined && !ed.body && (
          <div className="ask-grant small">{t('ap.ticketSame', { key: ed.key })}</div>
        )}
      </>
    )
  return (
    <>
      <Fold>
        {chs.length ? (
          chs.map((ch, i) => (
            <Fragment key={i}>
              {ch.path && (
                <div className="ask-path mono small">
                  <FileLink path={ch.path}>{ch.path}</FileLink>
                </div>
              )}
              {ch.lines.length ? <DiffLines ch={ch} /> : <div className="ask-grant small">{t('ap.noDiff')}</div>}
            </Fragment>
          ))
        ) : (
          <pre className="log ask-what">
            <PathText s={what} />
          </pre>
        )}
      </Fold>
      {str(o.cwd) && !chs.length && <div className="dim small mono">{t('ap.cwd', { dir: str(o.cwd)! })}</div>}
      {str(o.reason) && (
        <div className="dim small">
          <PathText s={str(o.reason)!} />
        </div>
      )}
      {str(o.grantRoot) && <div className="ask-grant small">{t('ap.grantRoot', { dir: str(o.grantRoot)! })}</div>}
      {askNetwork(ask.input) && (
        <div className="ask-grant small">{t('ap.network', { url: askNetwork(ask.input)! })}</div>
      )}
      {!!ask.hidden && <div className="ask-grant small">{tn('ap.hidden', ask.hidden)}</div>}
    </>
  )
}

function AskButtons({ ask, approve, keys }: { ask: Ask; approve: Approve; keys?: boolean }) {
  const off = useContext(HostDown),
    saveRule = useContext(SaveRule)
  const [always, setAlways] = useState(false),
    rule = saveRule && alwaysOf(ask).rule
  if (always && saveRule)
    return (
      <AlwaysForm
        ask={ask}
        save={saveRule}
        answer={(d) => approve(d, ask.id)}
        close={() => setAlways(false)}
      />
    )
  return (
    <>
      <button
        className="btn accent sm"
        disabled={off}
        onClick={() => approve('allow', ask.id)}
      >
        {t('ev.allowBtn')}
        {keys && <kbd>y</kbd>}
      </button>
      <AlwaysButton
        ask={ask}
        rule={rule ? () => setAlways(true) : undefined}
        approve={approve}
        keys={keys}
      />
      <button
        className="btn sm"
        disabled={off}
        onClick={() => approve('deny', ask.id)}
      >
        {t('ev.denyBtn')}
        {keys && <kbd>n</kbd>}
      </button>
      <button
        className="btn ghost sm"
        disabled={off}
        title={keys ? `${t('ap.denyStopTip')} (s)` : t('ap.denyStopTip')}
        onClick={() => approve('stop', ask.id)}
      >
        {t('ev.denyStopBtn')}
      </button>
      {ask.always && (
        <button
          className="btn ghost sm"
          disabled={off}
          title={keys ? `${t('ap.neverTip')} (⇧N)` : t('ap.neverTip')}
          onClick={() => approve('never', ask.id)}
        >
          {t('ev.neverBtn')}
        </button>
      )}
    </>
  )
}

// One "Always" (the design's deny-and-stop.html): what the agent grants until its session ends (the request's always),
// and a rule for the host. Both: a menu naming each; one: its own button. keys: the strip's, which the a key clicks
// (data-always).
function AlwaysButton({ ask, rule, approve, keys }: { ask: Ask; rule?: () => void; approve: Approve; keys?: boolean }) {
  const off = useContext(HostDown)
  const session = ask.always && (() => approve('always', ask.id))
  const at = keys ? ask.id : undefined,
    key = (s: string) => (keys ? `${s} (a)` : s)
  if (session && rule)
    return (
      <span
        style={{ display: 'contents' }}
        data-always={at}
      >
        <MenuButton
          className="btn sm"
          disabled={off}
          first
          title={key(t('ap.alwaysTip'))}
          items={() => [
            { label: t('ap.alwaysSession'), hint: ask.always, act: session },
            { label: t('ap.alwaysRule'), hint: t('ap.alwaysRuleHint'), act: rule },
          ]}
        >
          {t('ap.always')}
          {' ▾'}
        </MenuButton>
      </span>
    )
  if (!session && !rule) return null
  return (
    <button
      className="btn sm"
      disabled={off}
      data-always={at}
      title={session ? key(t('ap.alwaysTip')) : undefined}
      onClick={session || rule}
    >
      {session ? t('ap.alwaysScope', { scope: ask.always! }) : t('perm.always')}
    </button>
  )
}

// "Always…": a rule from this request, for its host. Its command's words, a click cutting one and those after it (the
// rule then holds any arguments there); saved, the request gets the rule's answer (ask leaves it to the human).
function AlwaysForm({
  ask,
  save,
  answer,
  close,
}: {
  ask: Ask
  save: (r: PermissionRule) => Promise<unknown>
  answer: (d: 'allow' | 'deny') => void
  close: () => void
}) {
  const w = alwaysWords(ask.tool, ask.input)
  const first = firstCut(w, ask.prefix)
  const [keep, setKeep] = useState(first)
  const [decision, setDecision] = useState<RuleDecision>('allow')
  const [why, setWhy] = useState('')
  const [d, setD] = useState<RuleDraft | null>(null) // its command edited by hand: the words no longer cut it
  const draft = d ?? { ...alwaysDraft(w, keep, decision), why }
  const s = useSave()
  const go = () => {
    const r = ruleOf(draft)
    if (r)
      void s
        .go(() => save(r))
        .then((ok) => {
          if (!ok) return
          if (r.decision !== 'ask') answer(r.decision)
          close()
        })
  }
  return (
    <div className="always">
      {w.kind === 'command' && !d && (
        <div className="perm-live">
          {w.words.map((x, i) => (
            <button
              key={i}
              type="button"
              className={`perm-word${i >= keep ? ' cut' : ''}`}
              onClick={() => setKeep(i >= keep ? i + 1 : Math.max(1, i))}
            >
              {x}
            </button>
          ))}
          <span className="perm-word any">… {t('perm.anyAfter')}</span>
          <small className="dim">
            {first < w.words.length && keep === first && `${t('perm.alwaysProposed')} `}
            {t('perm.alwaysCut')}
          </small>
        </div>
      )}
      {w.parts > 1 && <small className="warn">{t('perm.alwaysFirst')}</small>}
      <RuleEditor
        d={draft}
        set={(x) => (d || x.line !== draft.line ? setD(x) : (setDecision(x.decision), setWhy(x.why)))}
        save={go}
        cancel={close}
        busy={s.busy}
        saveLabel={t('perm.alwaysSave')}
        bare
      />
      {s.err && <div className="err small">{s.err}</div>}
    </div>
  )
}

// hosts: the chat's other hosts, for its hand-off.
type PlanOf = { act: (a: PlanAct) => void; handOff: (at: HandoffAt) => void; hosts: ForkAt['hosts'] }
// The strip's answers to a plan: each sends the composer's text with it; Hand off picks where the new chat's form opens
// (placeMenu, as the turn's Fork), that text in it.
function PlanButtons({ act, handOff, hosts }: PlanOf) {
  const off = useContext(HostDown)
  return (
    <>
      <button
        className="btn plan sm"
        disabled={off}
        onClick={() => act('approve')}
      >
        {t('ap.approve')}
        <kbd>y</kbd>
      </button>
      <MenuButton
        className="btn sm"
        disabled={off}
        items={() => placeMenu(handOff, hosts)}
      >
        {t('ap.handoff')}
        <Icon
          name="chevronDown"
          size={12}
        />
      </MenuButton>
      <button
        className="btn ghost sm push"
        disabled={off}
        onClick={() => act('deny')}
      >
        {t('ap.deny')}
        <kbd>n</kbd>
      </button>
    </>
  )
}

// An open decision in the stream (the design's decision bar; ui.tsx Decision after the primitives merge): its role's
// tag and title, aside right; the body; its actions, the hint after them. strip: the latest, over the composer.
function Card({
  role,
  tag,
  head,
  aside,
  strip,
  actions,
  hint,
  children,
}: {
  role?: 'question' | 'plan'
  tag: string
  head?: React.ReactNode
  aside?: React.ReactNode
  strip?: boolean
  actions?: React.ReactNode
  hint?: string
  children?: React.ReactNode
}) {
  return (
    <div
      className={`decision${role ? ` ${role}` : ''}${strip ? ' strip' : ''}`}
      role="region"
      aria-label={typeof head === 'string' ? head : tag}
    >
      <div className="decision-head">
        <span className="decision-title">
          <span className="decision-tag mono xs">{tag}</span>
          {head && <b>{head}</b>}
        </span>
        {aside}
      </div>
      {children}
      {actions && <div className="decision-actions">{actions}</div>}
      {hint && <span className="meta">{hint}</span>}
    </div>
  )
}

// One of several pending approvals in the transcript; the latest one is the strip above the composer.
export function Approval({ x, approve }: { x: Tool; approve: Approve }) {
  return (
    <Card
      tag={t('ap.tagApproval')}
      head={approvalQuestion(x.ask!)}
      actions={
        <AskButtons
          key={x.ask!.id}
          ask={x.ask!}
          approve={approve}
        />
      }
    >
      {x.ask!.review && <span className="xs muted">{reviewText(x.ask!.review)}</span>}
      <AskPreview ask={x.ask!} />
    </Card>
  )
}

// The open chat's latest pending approval, above its composer wherever the transcript is scrolled. waiting: other
// chats waiting for the human (waits), and how to go to the next. plan: a plan's answers (the plan is in the transcript).
// The strip's keys, as its buttons offer them: y n s, and a where it shows an Always (a rule only with SaveRule).
const stripKeys = (ask: Ask, rule: boolean) => {
  const o = alwaysOf(ask)
  return answersOf(ask)
    .filter((a) => a !== 'never' && (a !== 'always' || o.session || (o.rule && rule)))
    .map((a) => ANSWER_KEY[a])
    .join(' / ')
}
export function ApprovalStrip({
  ask,
  approve,
  plan,
  waiting,
  stopped,
}: {
  ask: Ask
  approve: Approve
  plan?: PlanOf
  waiting?: { n: number; jump: () => void }
  stopped?: 'row' | 'window' // Session.autoStop
}) {
  const isPlan = plan && planOf(ask) !== undefined,
    saveRule = useContext(SaveRule)
  return (
    <Card
      strip
      role={isPlan ? 'plan' : undefined}
      tag={t(isPlan ? 'ap.tagPlan' : 'ap.tagApproval')}
      head={approvalQuestion(ask)}
      aside={
        <span className="decision-aside">
          {waiting && (
            <button
              className="link xs"
              onClick={waiting.jump}
            >
              {tn('ap.waiting', waiting.n)}
            </button>
          )}
          {!isPlan && <span className="meta">{t('ap.keysHint', { keys: stripKeys(ask, !!saveRule) })}</span>}
        </span>
      }
      actions={
        isPlan ? (
          <PlanButtons {...plan} />
        ) : (
          <AskButtons
            key={ask.id}
            ask={ask}
            approve={approve}
            keys
          />
        )
      }
      hint={isPlan ? t('ap.planHint') : undefined}
    >
      {stopped && <span className="xs warn">{t(`perm.stopped.${stopped}`)}</span>}
      {ask.review && <span className="xs muted">{reviewText(ask.review)}</span>}
      {!isPlan && <AskPreview ask={ask} />}
    </Card>
  )
}

// The open chat's pending question, above its composer as an approval's strip: one question at a time under its
// header steps, its options as rows (a radio, or a checkbox when multi) and, when custom, a typed answer (masked when
// secret) that stands in for a single pick. 1–9 picks, Enter goes on (the last sends them all), Esc declines.
export function QuestionCard({
  q,
  answer: reply,
}: {
  q: Ev<'question'>
  answer: (answers: string[][] | null) => void
}) {
  const off = useContext(HostDown)
  const k = `${q.session}/${q.id}`,
    kept = useRef(keptAnswer(k)).current,
    sent = useRef(false)
  const [i, setI] = useState(kept?.i ?? 0)
  // a step's change unmounts the focused option: its first option takes the focus so the keys go on (not on mount: the
  // composer keeps it)
  const card = useRef<HTMLDivElement>(null),
    shown = useRef(i)
  useEffect(() => {
    if (shown.current !== i)
      card.current?.querySelector<HTMLElement>(touch() ? 'button.q-opt' : 'button.q-opt, .q-other input')?.focus()
    shown.current = i
  }, [i])
  const [picked, setPicked] = useState<number[][]>(() => kept?.picked ?? q.questions.map(() => []))
  const [typed, setTyped] = useState<string[]>(() => kept?.typed ?? q.questions.map(() => ''))
  useKeepAnswer(k, () => (sent.current ? null : { i, picked, typed }))
  const set = <T,>(xs: T[], j: number, v: T) => xs.map((x, k) => (k === j ? v : x))
  const own = (j: number) => typed[j]!.trim()
  const answers = q.questions.map((x, j) => {
    const ticks = picked[j]!.map((k) => x.options[k]!.label)
    return x.multi ? [...ticks, ...(own(j) ? [own(j)] : [])] : own(j) ? [own(j)] : ticks
  })
  const answer = (a: string[][] | null) => ((sent.current = true), reply(a))
  const x = q.questions[i]!,
    last = i === q.questions.length - 1,
    ready = answers[i]!.length > 0
  const pick = (k: number) => {
    if (off || k >= x.options.length) return
    const p = picked[i]!
    setPicked(set(picked, i, x.multi ? (p.includes(k) ? p.filter((y) => y !== k) : [...p, k]) : [k]))
    if (!x.multi) setTyped(set(typed, i, ''))
  }
  // the last step sends only when every question has an answer (the steps let it be reached first), else goes to the gap
  const gap = answers.findIndex((a) => !a.length)
  const next = () => (!ready || off ? undefined : !last ? setI(i + 1) : gap < 0 ? answer(answers) : setI(gap))
  const onKey = (e: KeyboardEvent) => {
    if (imeKey(e.nativeEvent)) return // Enter/Escape confirm or cancel the IME
    const field = (e.target as HTMLElement).tagName === 'INPUT'
    if (e.key === 'Escape') return (e.preventDefault(), answer(null))
    if (e.key === 'Enter' && (field || (e.target as HTMLElement).classList.contains('q-opt')))
      return (e.preventDefault(), next())
    if (!field && /^[1-9]$/.test(e.key)) (e.preventDefault(), pick(+e.key - 1))
  }
  return (
    <div
      ref={card}
      className="decision question strip q-card"
      role="region"
      aria-label={x.text}
      onKeyDown={onKey}
    >
      <div className="decision-head">
        {q.questions.length > 1 ? (
          <div className="q-steps">
            {q.questions.map((y, j) => (
              <button
                key={j}
                className={`q-step${j === i ? ' on' : ''}${answers[j]!.length ? ' done' : ''}`}
                aria-current={j === i ? 'step' : undefined}
                onClick={() => setI(j)}
              >
                {answers[j]!.length > 0 && <span className="ok">✓</span>}
                {y.header ? `${j + 1}. ${y.header}` : j + 1}
              </button>
            ))}
          </div>
        ) : (
          <span className="decision-title">
            <span className="decision-tag mono xs">{t('ap.tagQuestion')}</span>
          </span>
        )}
        <span className="meta">{t(x.multi ? 'q.multiHint' : 'q.hint')}</span>
      </div>
      <b className="q-text">
        <PathText s={x.text} />
      </b>
      <div
        className="q-opts"
        role={x.multi ? 'group' : 'radiogroup'}
        aria-label={x.text}
      >
        {x.options.map((o, k) => {
          const on = picked[i]!.includes(k) && (x.multi || !own(i))
          return (
            <button
              key={o.label}
              className="q-opt"
              role={x.multi ? 'checkbox' : 'radio'}
              aria-checked={on}
              disabled={off}
              onClick={() => pick(k)}
            >
              <span className="q-key">{x.multi ? on && '✓' : k < 9 && k + 1}</span>
              <span className="q-body">
                <b>
                  <PathText s={o.label} />
                </b>
                {o.description && (
                  <span className="xs muted">
                    <PathText s={o.description} />
                  </span>
                )}
              </span>
            </button>
          )
        })}
        {x.custom && (
          <label
            className="q-other"
            aria-checked={!!own(i)}
          >
            <span className="q-key">{x.multi ? own(i) && '✓' : x.options.length < 9 && x.options.length + 1}</span>
            <input
              key={i}
              className="input mono"
              type={x.secret ? 'password' : 'text'}
              placeholder={t('q.otherPlaceholder')}
              value={typed[i]}
              disabled={off}
              autoComplete="off"
              onChange={(e) => (setTyped(set(typed, i, e.target.value)), x.multi || setPicked(set(picked, i, [])))}
            />
          </label>
        )}
      </div>
      <div className="decision-actions q-acts">
        <button
          className="btn ghost sm"
          disabled={off}
          onClick={() => answer(null)}
        >
          {t('q.decline')}
          <kbd>esc</kbd>
        </button>
        <span className="grow" />
        {i > 0 && (
          <button
            className="btn sm"
            onClick={() => setI(i - 1)}
          >
            {t('q.back')}
          </button>
        )}
        <button
          className="btn solid sm"
          disabled={off || !ready}
          onClick={next}
        >
          {t(last ? 'q.submit' : 'q.next')}
          <kbd>↵</kbd>
        </button>
      </div>
    </div>
  )
}

// The agent's task list as a checklist: done struck through, the active one bright.
export const TodoList = ({ items }: { items: TodoItem[] }) => (
  <div className="todos">
    <div className="hd">
      <Icon
        name="listChecks"
        size={12}
      />
      {t('todos.title')}
      <span className="n">{`${todoCount(items).done}/${items.length}`}</span>
    </div>
    {items.map((x, i) => (
      <div
        key={i}
        className={`todo ${x.status}`}
      >
        <span className="g">{TODO_GLYPH[x.status]}</span>
        <span className="t">{x.text}</span>
      </div>
    ))}
  </div>
)

// Above the composer while something on the list is left (steps.ts openTodos): the active item, else the next
// pending, and the count; a click opens the whole list above it.
export function TodoStrip({ items }: { items: TodoItem[] }) {
  const [open, setOpen] = useState(false)
  const now = currentTodo(items)
  return (
    <div className="todo-strip">
      {open && <TodoList items={items} />}
      <button
        className="ghost"
        aria-expanded={open}
        title={t(open ? 'todos.hide' : 'todos.show')}
        onClick={() => setOpen(!open)}
      >
        {now && (
          <span className="cur trunc">
            <span className="g">{TODO_GLYPH[now.status]}</span>
            {now.text}
          </span>
        )}
        <span className="n">{`${todoCount(items).done}/${items.length}`}</span>
        <Icon
          name="chevronDown"
          size={12}
        />
      </button>
    </div>
  )
}

export type Approve = (d: Answer, id: string) => void

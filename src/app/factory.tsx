/** @jsxImportSource react */
// The Factory screen (overlay "factory"), in views (fv, picked in the sidebar's Factory rows): Line, each project's
// queue, one row per ticket (lane.ts), its title to the ticket page, Answer opening its Needs you entry in place; Needs you, a list with the picked entry's detail; the Gate, one proposal at a time; Decisions.
// Every connected host's factory line (factory.list, polled while open), by
// project: its items with their state, turns, $ and why they are where they are, the andon (factory.halt), the human's
// answers to a waiting item (factory.resolve), and the log. Needs you, on top: each item waiting for the human, asking
// (its builder's question, answered here through session.answer) or with a watchdog note, with why. Enqueueing is by key, through the readiness card
// (EnqueueForm, factory.ready): the ticket's facts and the brief the builder gets, read before it goes. A project's line
// is set up in its settings (setUp: Settings, on its Factory section). Each project's outcomes line (factory.metrics):
// its held rate always with its interval, never a bare percentage. The Gate: each proposal (a line agent's, untrusted
// text shown to read, never run) with its source and why it did not pass by itself, and the human's verdict on it. A
// document kind's delivered item waits in Needs you with its document (the agent's markdown, rendered as a chat's, never
// run) for the human's accept or reject (factory.accept). A builder's question to the human (factory.ask, untrusted
// text) waits there too, for the human's answer (factory.answer); one to a role shows in its row and the log. So does a
// builder's dispute of a criterion (untrusted why, the inspector's evidence) for keep or drop (factory.dispute), and a
// document a role accepted under role+report, till the human has seen it (factory.accept seen); one a role accepts
// waits for the role, not the human. A project's product decides first what would wait for the human: its decision
// pending the human (no watch: to confirm; blocked or doubted by the watch, with its reason; escalated) waits in Needs
// you (factory.confirm), a matter with the product meanwhile does not. Decisions: the journal (factory.decisions),
// searched and by project. A project's autopass paused after blocks in a row shows so, with Resume (factory.resume).
// A revision (factory.revise) links the decision it revises. A project's watch shows its admission (admitted k/n, or
// shadow: the human confirms each decision); one a weekly run took waits in Needs you, to evaluate again. Lessons: a
// project's (factory.lessons), active with their counts, proposed (a model's wording: untrusted, edited and approved or
// rejected here, factory.lesson; they wait in Needs you too), retired. Kinds: the built-in ones and the project's own
// ([factory.kinds]): a ticket's from its Kind line, an FP-<n>'s picked at the gate. The router line (factory.route): by kind, each builder model's
// share with its interval and $, and the best one.
// Merge and release by rule: a pr row's Accept <sha> (factory.accept, M5, M6), an escaped row's Settle while it blocks a
// release (factory.settle), the queue head's Sign off release <sha> while R5 waits (factory.release_signoff); the waits
// themselves in where the row stands (lane.ts standing).
import { Fragment, useEffect, useState, type ReactNode } from 'react'

import {
  acceptable,
  chainOf,
  epicOf,
  escapable,
  headOf,
  laneOf,
  laneOrder,
  classable,
  classNames,
  needsHuman,
  needWhy,
  pipsOf,
  short,
  standing,
  titleOf,
  toPrOk,
  unowned,
  unownedOf,
} from '../client/lane.ts'
import { providerOut } from '../client/look.ts'
import { decisionModels } from '../client/models.ts'
import { ago, state, msg } from '../client/store.ts'
import { kindsFor } from '../client/ticket-edit.ts'
import { FACTORY_FALLBACK_MS, onFactory } from '../client/ticket-lane.ts'
import { feed } from '../client/views.ts'
import { kindName, t } from '../i18n/index.ts'
import {
  GATE,
  RUNNING,
  type FactoryItem,
  type FactoryKind,
  type FactoryMetrics,
  type FactoryRoute,
  type Result,
  type Session,
} from '../protocol.ts'
import { AskCard, Dispute, DocCard, LineQuestion, QuestionCard, Spent, StatePip } from './chat.tsx'
import { Decisions, watchLine } from './factory-decisions.tsx'
import { EnqueueForm, WriteRows } from './factory-enqueue.tsx'
import { lessonActs, Lessons } from './factory-lessons.tsx'
import {
  ItemVerdict,
  ViewButtons,
  viewTip,
  openView,
  Kind,
  Cls,
  sameFamily,
  summary,
  outcomes,
  kindsLine,
  routeLine,
  projectsOf,
  type FactoryProject,
} from './factory-parts.tsx'
import { kbd, letter } from './keys.ts'
import { Pips } from './lane.tsx'
import { links } from './markdown.tsx'
import type { Client } from './modals.tsx'
import { loadout } from './models.tsx'
import { usePhone } from './phone.tsx'
import { isRemote } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Chip, Menu, type Anchor, type MenuItems } from './ui/menu.tsx'
import { Empty, IconButton } from './ui/ui.tsx'

export interface Enqueue {
  host: string
  project: string
  key: string
} // host, project: "" when not settled
export type Lists = Record<string, Result<'factory.list'>> // by host

const url = (s: string | null) => (s && /^https:\/\/\S+$/.test(s) ? s : undefined)

export type SetUp = (host: string, project: string) => void

export type FactoryView = 'line' | 'needs' | 'gate' | 'decisions'
// What the sidebar shows under Factory: the counts and the first set-up project (its settings).
export interface FactoryCounts {
  needs: number
  gate: number
  first?: { host: string; id: string }
}
const GATE_KEYS: Record<string, 'kill' | 'defer' | 'clarify' | 'research'> = {
  k: 'kill',
  d: 'defer',
  c: 'clarify',
  r: 'research',
}

export function Factory({
  client,
  pre,
  fv = 'line',
  go,
  close,
  openChat,
  openTicket,
  setUp,
  onCounts,
}: {
  client: Client
  pre?: Enqueue
  fv?: FactoryView
  go: (fv: FactoryView) => void
  close: () => void
  openChat: (host: string, s: Session) => void
  openTicket?: (key: string) => void
  setUp: SetUp
  onCounts?: (n: FactoryCounts) => void
}) {
  const [lists, setLists] = useState<Lists>({})
  const [metrics, setMetrics] = useState<Record<string, FactoryMetrics[]>>({}) // by host
  const [routes, setRoutes] = useState<Record<string, FactoryRoute[]>>({}) // by host
  const [err, setErr] = useState('')
  const [tick, setTick] = useState(0)
  const [notes, setNotes] = useState<Record<string, string>>({}) // a gate or delivered item's note, by host/project/key
  const [kinds, setKinds] = useState<Record<string, FactoryKind>>({}) // a gate item's kind as the human set it, by host/project/key
  const [classes, setClasses] = useState<Record<string, string>>({}) // a gate item's class as the human set it, likewise
  const [off, setOff] = useState<Record<string, number[]>>({}) // a write batch's rows the human unchecked, by host/project/key
  const [form, setForm] = useState(!!pre) // Put a ticket on the gate: the enqueue form under the bar
  const [sel, setSel] = useState('') // Needs you: the picked entry's k
  const [gsel, setGsel] = useState('') // the Gate: the picked proposal's k
  const [answering, setAnswering] = useState('') // Line: the row whose Needs you entry is open under it, its k
  const [bare, setBare] = useState('') // Line: the project (host/id) showing only its runs with no initiative
  const phone = usePhone() // the sidebar's view rows are not there: chips under the bar (Needs you is a tab of its own)
  // Line: a held row whose escaped defect is being told (factory.escape), its k, and the reason typed (required)
  const [escaping, setEscaping] = useState({ k: '', why: '' })
  const [ctx, setCtx] = useState<{ at: Anchor; items: MenuItems } | null>(null) // Line: a row's acts, by right-click or ⋯
  const up = state.hosts.filter((h) => h.connected).map((h) => h.name)
  const [typesafe, setTypesafe] = useState<Record<string, string | undefined>>({}) // each host's TypeSafe model (HostSettings.typesafe), for the pickers; read with each poll
  // Each host's list as it comes (a slow host holds back no other); again when hostd says a line changed, else the next
  // poll once all answered.
  useEffect(() => onFactory(client, () => setTick((n) => n + 1)), [])
  useEffect(() => {
    let live = true,
      timer: Timer | undefined
    void Promise.all(
      up.flatMap((h) => [
        client.call(h, 'factory.list', {}).then(
          (r) => live && (feed(h, r.items), setLists((m) => ({ ...m, [h]: r }))),
          () => {},
        ),
        client.call(h, 'factory.metrics', {}).then(
          (r) => live && setMetrics((m) => ({ ...m, [h]: r })),
          () => {},
        ), // an older hostd has none
        client.call(h, 'factory.route', {}).then(
          (r) => live && setRoutes((m) => ({ ...m, [h]: r })),
          () => {},
        ),
        client.call(h, 'settings.get', {}).then(
          (r) => live && setTypesafe((m) => ({ ...m, [h]: r.host.typesafe?.model })),
          () => {},
        ),
      ]),
    ).then(() => void (live && (timer = setTimeout(() => setTick((n) => n + 1), FACTORY_FALLBACK_MS))))
    return () => void ((live = false), clearTimeout(timer))
  }, [tick, up.join()])
  const act = (p: Promise<unknown>) =>
    p.then(
      () => (setErr(''), setTick((n) => n + 1)),
      (e) => setErr(msg(e)),
    )
  // A waiting item's To PR (a push and gh pr create): its buttons give way to a progress line till the call is back;
  // hostd's busy says the same to every other client.
  const [going, setGoing] = useState('')
  const resolve = (host: string, k: string, project: string, key: string, to: 'queued' | 'pr' | 'dropped') => {
    if (to === 'pr') setGoing(k) // requeue and drop are quick; their refusal while a PR is made is said
    return act(client.call(host, 'factory.resolve', { project, key, to })).finally(() =>
      setGoing((g) => (g === k ? '' : g)),
    )
  }

  // A project shows while its line is set up, has items or is halted; its name from the host's list.
  const shown = Object.entries(lists).filter(([host]) => up.includes(host))
  const projects = projectsOf(shown, metrics, routes)
  const candidates = state.hosts
    .filter((h) => h.connected)
    .flatMap((h) => h.projects.filter((p) => p.git).map((p) => ({ host: h.name, p })))
  const chatOf = (host: string, i: FactoryItem, id = i.session) =>
    state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === id)
  const needs = projects.flatMap((p) =>
    p.items.filter(needsHuman).map((i) => ({ p, i, k: `${p.host}/${p.id}/${i.key}` })),
  )
  const ruling = projects.flatMap((p) => p.decisions.filter((d) => d.pending).map((d) => ({ p, d })))
  const lost = projects.filter((p) => p.admission?.lost)
  const proposed = projects.flatMap((p) =>
    (lists[p.host]?.lessons ?? []).filter((l) => l.project === p.id).map((l) => ({ p, l })),
  )
  const gate = projects.flatMap((p) =>
    p.items.filter((i) => GATE.includes(i.state)).map((i) => ({ p, i, k: `${p.host}/${p.id}/${i.key}` })),
  )
  const first = projects.find((p) => p.config)

  // ⌘↵: the primary act of the entry or proposal on screen, set while its body renders.
  let primary: (() => unknown) | undefined
  const prim = (f: () => unknown) => ((primary ??= f), f)
  const note = (k: string) => ({
    value: notes[k] ?? '',
    onChange: (e: { target: { value: string } }) => setNotes({ ...notes, [k]: e.target.value }),
  })
  const clear = (k: string) => () => setNotes((n) => ({ ...n, [k]: '' }))

  // Needs you: one entry per lost admission, proposed lesson, pending decision and waiting item; why it is here, its body.
  const where = (p: FactoryProject) => `${p.name} · ${p.host}`
  const inbox: {
    k: string
    item?: FactoryItem
    row: string
    key: string
    kind?: string
    where: string
    ts?: number
    why: string
    attr: Record<string, string | number>
    body: () => ReactNode
  }[] = [
    ...lost.map((p) => ({
      k: `${p.host}/${p.id}/admission`,
      row: `admission:${p.id}`,
      key: p.name,
      where: p.host,
      attr: { 'data-admission': p.id },
      why: t('factory.admissionLost', {
        agree: p.admission!.eval?.agree ?? 0,
        n: p.admission!.eval?.n ?? 0,
        model: p.admission!.model,
      }),
      body: () => (
        <div className="fac-acts">
          {!isRemote && (
            <button
              className="sm primary"
              onClick={prim(() => act(client.call(p.host, 'factory.watch_eval', { project: p.id })))}
            >
              {t('factory.evalAgain')}
            </button>
          )}
        </div>
      ),
    })),
    ...proposed.map(({ p, l }) => ({
      k: `${p.host}/L${l.id}`,
      row: `lesson:${l.id}`,
      key: `L${l.id}`,
      where: where(p),
      ts: l.ts,
      attr: { 'data-lesson': l.id },
      why: t('factory.lessonFrom', { key: l.source.key }),
      body: () =>
        lessonActs(
          client,
          p.host,
          l,
          act,
          notes[`${p.host}/L${l.id}`] ?? l.text,
          (v) => setNotes((n) => ({ ...n, [`${p.host}/L${l.id}`]: v })),
          prim,
        ),
    })),
    ...ruling.map(({ p, d }) => ({
      k: `${p.host}/${d.id}`,
      row: `decision:${d.id}`,
      key: d.key,
      where: where(p),
      ts: d.ts,
      attr: { 'data-decision': d.id },
      why: `${t(`factory.ask.${d.outcome as 'confirm' | 'blocked' | 'unsure' | 'escalated'}`, { verdict: d.verdict ?? '', role: d.by.replace(/^product:/, '') })}${d.revises ? ` · ${t('factory.revises', { id: d.revises })}` : ''}`,
      body: () => (
        <AskCard
          head={d.matter}
          done={d.outcome === 'escalated'}
          foot={
            d.outcome !== 'escalated' && (
              <>
                <button
                  className="sm primary"
                  onClick={prim(() =>
                    act(client.call(p.host, 'factory.confirm', { project: p.id, decision: d.id, ok: true })),
                  )}
                >
                  {t('factory.confirm')}
                </button>
                <button
                  className="sm"
                  onClick={() =>
                    act(client.call(p.host, 'factory.confirm', { project: p.id, decision: d.id, ok: false }))
                  }
                >
                  {t('factory.rejectDecision')}
                </button>
              </>
            )
          }
        >
          <div>{d.reason}</div>
          {d.text && <pre className="small">{d.text}</pre>}
          {d.watch && <div className="dim small">{watchLine(d)}</div>}
        </AskCard>
      ),
    })),
    ...needs.map(({ p, i, k }) => ({
      k,
      item: i,
      row: `need:${i.key}`,
      key: i.key,
      kind: i.kind,
      where: where(p),
      ts: i.updatedAt,
      attr: { 'data-need': i.key },
      why: needWhy(i),
      body: () => {
        const chat = chatOf(p.host, i)
        return (
          <>
            <div
              className="dim small"
              data-chain
            >
              {t('factory.chain', { chain: chainOf(i, p.config?.product?.goal) })}
            </div>
            {i.state === 'delivered' && (
              <DocCard
                head={titleOf(i)}
                doc={i.result}
                foot={
                  <>
                    <input
                      aria-label={t('factory.rejectNote')}
                      placeholder={t('factory.rejectNote')}
                      {...note(k)}
                    />
                    {(['accept', 'reject'] as const).map((v) => {
                      const f = () =>
                        act(
                          client
                            .call(p.host, 'factory.accept', {
                              project: p.id,
                              key: i.key,
                              verdict: v,
                              ...(notes[k]?.trim() && { note: notes[k] }),
                            })
                            .then(clear(k)),
                        )
                      return (
                        <button
                          key={v}
                          className={v === 'accept' ? 'sm primary' : 'sm'}
                          onClick={v === 'accept' ? prim(f) : f}
                        >
                          {t(`factory.${v}`)}
                        </button>
                      )
                    })}
                  </>
                }
              />
            )}
            {i.report && (
              <DocCard
                head={titleOf(i)}
                doc={i.result}
                foot={
                  <button
                    className="sm primary"
                    onClick={prim(() =>
                      act(client.call(p.host, 'factory.accept', { project: p.id, key: i.key, verdict: 'seen' })),
                    )}
                  >
                    {t('factory.seen')}
                  </button>
                }
              />
            )}
            {i.dispute && !i.dispute.product && (
              <Dispute
                criterion={i.dispute.criterion}
                text={i.dispute.text}
                why={i.dispute.why}
                evidence={i.dispute.evidence}
                live
                foot={
                  <>
                    <input
                      aria-label={t('factory.disputeNote')}
                      placeholder={t('factory.disputeNote')}
                      {...note(k)}
                    />
                    {(['keep', 'drop'] as const).map((v) => {
                      const f = () =>
                        act(
                          client
                            .call(p.host, 'factory.dispute', {
                              project: p.id,
                              key: i.key,
                              verdict: v,
                              ...(notes[k]?.trim() && { note: notes[k] }),
                            })
                            .then(clear(k)),
                        )
                      return (
                        <button
                          key={v}
                          className={v === 'keep' ? 'sm primary' : 'sm'}
                          onClick={v === 'keep' ? prim(f) : f}
                        >
                          {t(v === 'keep' ? 'factory.keep' : 'factory.dropCriterion')}
                        </button>
                      )
                    })}
                  </>
                }
              />
            )}
            {i.asking?.to === 'human' && !i.asking.product && (
              <LineQuestion
                key={`${k}/${i.asking.ts}`}
                to="human"
                question={i.asking.question}
                options={i.asking.options}
                unanswered={i.asking.unanswered}
                live={!i.asking.answered}
                sent={i.asking.answered}
                prim={prim}
                answer={
                  i.asking.answered
                    ? undefined
                    : (text) => {
                        // the card's the call itself (refused: its text stays), the error shown aside
                        const a = client.call(p.host, 'factory.answer', { project: p.id, key: i.key, text })
                        void act(a)
                        return a
                      }
                }
              />
            )}
            {i.verdict && (
              <ItemVerdict
                v={i.verdict}
                by={chatOf(p.host, i, i.inspector)}
                open
              />
            )}
            {i.ask && i.session && (
              <QuestionCard
                key={`${i.session}/${i.ask.id}`}
                q={{
                  type: 'question',
                  id: i.ask.id,
                  questions: i.ask.questions,
                  session: i.session,
                  seq: 0,
                  ts: i.ask.ts,
                }}
                answer={(answers) =>
                  act(client.call(p.host, 'session.answer', { session: i.session!, id: i.ask!.id, answers }))
                }
              />
            )}
            <div className="fac-acts">
              {i.state === 'waiting-human'
                && (i.busy || going === k ? (
                  <span className="dim small">{t('page.need.busy')}</span>
                ) : (
                  <>
                    <button
                      className="sm primary"
                      onClick={prim(() => resolve(p.host, k, p.id, i.key, 'queued'))}
                    >
                      {t('factory.requeue')}
                    </button>
                    {toPrOk(i, p.config) && (
                      <button
                        className="sm"
                        onClick={() => resolve(p.host, k, p.id, i.key, 'pr')}
                      >
                        {t('factory.toPr')}
                      </button>
                    )}
                    <button
                      className="sm"
                      onClick={() => resolve(p.host, k, p.id, i.key, 'dropped')}
                    >
                      {t('factory.drop')}
                    </button>
                  </>
                ))}
              {chat && (
                <button
                  className="sm"
                  onClick={() => openChat(p.host, chat)}
                >
                  {t('work.openChat')}
                </button>
              )}
              <ViewButtons
                host={p.host}
                i={i}
                names={p.views}
                act={act}
                client={client}
              />
            </div>
          </>
        )
      },
    })),
  ]
  const cur = inbox.find((x) => x.k === sel) ?? inbox[0]
  const g = gate.find((x) => x.k === gsel) ?? gate[0]
  const needK = new Set(needs.map((x) => x.k)),
    gateK = new Set(gate.map((x) => x.k))
  // A write batch's checked rows: all but the human's unchecked and those changed in the tracker since.
  const checked = (x: (typeof gate)[number]) =>
    (x.i.writes ?? []).flatMap((w, n) => (w.changed || off[x.k]?.includes(n) ? [] : [n]))
  const verdict = (x: (typeof gate)[number], v: 'go' | 'clarify' | 'defer' | 'research' | 'kill') =>
    act(
      client
        .call(x.p.host, 'factory.gate', {
          project: x.p.id,
          key: x.i.key,
          verdict: v,
          ...(notes[x.k]?.trim() && { note: notes[x.k] }),
          ...(v !== 'research' && v !== 'kill' && kinds[x.k] && kinds[x.k] !== x.i.kind && { kind: kinds[x.k] }),
          ...(v === 'go' && classes[x.k] && classes[x.k] !== x.i.class && { class: classes[x.k] }),
          ...(v === 'go' && x.i.writes && { rows: checked(x) }),
        })
        .then(clear(x.k)),
    )
  const verdicts = (x: (typeof gate)[number]) =>
    (['kill', 'defer', 'clarify', 'research'] as const).filter(
      (v) => (x.i.state === 'proposed' || v === 'kill' || v === 'research') && !(x.i.writes && v === 'research'),
    ) // a write batch never runs: no research

  const firstK = first ? `${first.host}/${first.id}` : ''
  useEffect(
    () =>
      void onCounts?.({
        needs: inbox.length,
        gate: gate.length,
        ...(first && { first: { host: first.host, id: first.id } }),
      }),
    [inbox.length, gate.length, firstK],
  )
  // The view's keys, never while typing (⌘↵ there too): Line N, G; Needs you J, K; the Gate K, D, C, R.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      // Only from the Factory itself or nothing focused: ⌘↵ in a sidebar field is not the Factory's.
      if (
        e.defaultPrevented
        || el?.closest?.('.menu, .modal, .q-card')
        || (el?.closest && el.tagName !== 'BODY' && !el.closest('.factory'))
      )
        return
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') return primary && (e.preventDefault(), void primary())
      if (e.metaKey || e.ctrlKey || e.altKey || el?.isContentEditable || el?.matches?.('input, textarea, select'))
        return
      const k = letter(e)
      if (fv === 'line' && k === 'n') go('needs')
      else if (fv === 'line' && k === 'g') setForm((f) => !f)
      else if (fv === 'needs' && (k === 'j' || k === 'k') && cur)
        setSel(inbox[Math.max(0, Math.min(inbox.length - 1, inbox.indexOf(cur) + (k === 'j' ? 1 : -1)))]!.k)
      else if (fv === 'gate' && g && k && GATE_KEYS[k] && verdicts(g).includes(GATE_KEYS[k]))
        void verdict(g, GATE_KEYS[k])
      else return
      e.preventDefault()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  // A row of the queue: its title opens the ticket page (a proposal, no ticket yet: the Gate); Answer opens its Needs
  // you entry under it, answered in place (the same call: gone everywhere).
  const row = (p: FactoryProject, i: FactoryItem) => {
    const k = `${p.host}/${p.id}/${i.key}`,
      s = standing(i, p.items, p.config),
      link = url(i.reason),
      open = answering === k && inbox.find((x) => x.k === k)
    const opens = gateK.has(k) ? () => (setGsel(k), go('gate')) : openTicket && (() => openTicket(i.key))
    const call =
      (
        m: 'factory.gate' | 'factory.stop' | 'factory.accept' | 'factory.resolve' | 'factory.settle' | 'factory.class',
        rest: object = {},
      ) =>
      () =>
        act(client.call(p.host, m, { project: p.id, key: i.key, ...rest } as never))
    const chat = chatOf(p.host, i)
    // The row's acts, all in its menu (right-click or ⋯); the first one with attr is its button too, primary unless quiet.
    const acts: {
      label: string
      act: () => unknown
      attr?: Record<string, string | boolean>
      quiet?: boolean
      title?: string
      danger?: boolean
      disabled?: boolean
    }[] = [
      ...(needK.has(k)
        ? [
            {
              label: t('factory.lane.answer'),
              act: () => setAnswering(open ? '' : k),
              attr: { 'aria-expanded': !!open },
            },
          ]
        : []),
      ...(gateK.has(k) && !i.writes
        ? [{ label: t('factory.enqueue'), act: call('factory.gate', { verdict: 'go' }), attr: { 'data-go': i.key } }]
        : []), // a write batch: its rows are the Gate's
      ...(acceptable(i, p.config)
        ? [
            {
              label: t('factory.accept.sha', { sha: short(i.sha!) }),
              title: i.sha!,
              act: call('factory.accept', { verdict: 'accept' }),
              attr: {},
            },
          ]
        : []),
      ...(RUNNING.includes(i.state)
        ? [{ label: t('factory.stop'), act: call('factory.stop'), attr: {}, quiet: true }]
        : []),
      ...(gateK.has(k) && !i.writes
        ? [{ label: t('factory.kill'), act: call('factory.gate', { verdict: 'kill' }), danger: true }]
        : []),
      ...(i.state === 'pr'
        ? [{ label: t('factory.drop'), act: call('factory.resolve', { to: 'dropped' }), danger: true }]
        : []),
      ...(i.unsettled
        ? [{ label: t('factory.settle'), title: t('factory.settleWhy'), act: call('factory.settle') }]
        : []),
      ...p.views.map((name) => {
        const v = i.views?.find((x) => x.name === name)
        return {
          label: name,
          title: viewTip(v, name),
          disabled: v?.state === 'building',
          act: () => act(openView(client, p.host, i, name)),
        }
      }),
      ...(classable(i)
        ? classNames(p.config)
            .filter((x) => x !== i.class)
            .map((x) => ({ label: t('factory.classSet', { cls: x }), act: call('factory.class', { class: x }) }))
        : []),
      ...(escapable(i)
        ? [
            {
              label: t('factory.escape'),
              act: () => setEscaping(escaping.k === k ? { k: '', why: '' } : { k, why: '' }),
            },
          ]
        : []),
    ]
    const inline = acts[0]?.attr ? acts[0] : undefined
    const goes = [
      ...(opens ? [{ label: t('work.menu.openTicket'), act: opens }] : []),
      ...(chat ? [{ label: t('work.openChat'), act: () => openChat(p.host, chat) }] : []),
    ]
    const items = (): MenuItems => [
      ...acts.map(({ label, title, danger, disabled, act }) => ({ label, title, danger, disabled, act })),
      ...(acts.length && goes.length ? [null] : []),
      ...goes,
    ]
    const more = acts.length + goes.length > (inline ? 1 : 0)
    return (
      <Fragment key={i.key}>
        <tr
          className={s.tone}
          data-key={i.key}
          data-state={i.state}
          data-lane={laneOf(i)}
          onMouseDown={(e) => e.button === 2 && e.preventDefault()}
          onContextMenu={(e) => (e.preventDefault(), setCtx({ at: { x: e.clientX, y: e.clientY }, items: items() }))}
        >
          <td className="mono">
            {i.key}
            {i.run > 1 ? <span className="dim">#{i.run}</span> : null}
          </td>
          <td>
            {i.kind !== 'code' && (
              <>
                <Kind i={i} />{' '}
              </>
            )}
            {i.class && (
              <>
                <Cls i={i} />{' '}
              </>
            )}
            {opens ? (
              <button
                className="fac-open"
                onClick={opens}
              >
                {titleOf(i)}
              </button>
            ) : (
              titleOf(i)
            )}
            {i.parent && <span className="dim"> · {epicOf(i)}</span>}
          </td>
          <td>
            <Pips ps={pipsOf(i)} />
          </td>
          <td title={s.text}>
            <StatePip state={i.state} /> <span className={`fac-why ${s.tone}`}>{s.text}</span>
            {link && (
              <button
                className="link small"
                title={link}
                onClick={() => links.open(link)}
              >
                {' '}
                <Icon
                  name="arrowUpRight"
                  size={12}
                />
              </button>
            )}
          </td>
          <td>
            {i.turns || i.costUsd ? (
              <Spent
                turns={i.turns}
                cost={i.costUsd}
              />
            ) : (
              <span className="spent">—</span>
            )}
          </td>
          <td className="fac-rowacts">
            {inline && (
              <button
                className={inline.quiet ? 'sm' : 'sm primary'}
                title={inline.title}
                {...inline.attr}
                onClick={inline.act}
              >
                {inline.label}
              </button>
            )}
            {more && (
              <IconButton
                icon="more"
                className="dots reveal"
                label={t('menu.more')}
                onClick={(e) => setCtx({ at: e.currentTarget.getBoundingClientRect(), items: items() })}
              />
            )}
          </td>
        </tr>
        {open && (
          <tr data-answer={i.key}>
            <td
              className="fac-ans"
              colSpan={6}
              {...open.attr}
            >
              {open.body()}
            </td>
          </tr>
        )}
        {escaping.k === k && (
          <tr data-escape={i.key}>
            <td
              className="fac-ans"
              colSpan={6}
            >
              <div className="fac-acts">
                <input
                  aria-label={t('factory.escapeWhy')}
                  placeholder={t('factory.escapeWhy')}
                  value={escaping.why}
                  onChange={(e) => setEscaping({ k, why: e.target.value })}
                />
                <button
                  className="sm primary"
                  disabled={!escaping.why.trim()}
                  onClick={() =>
                    act(
                      client
                        .call(p.host, 'factory.escape', { project: p.id, key: i.key, reason: escaping.why.trim() })
                        .then(() => setEscaping({ k: '', why: '' })),
                    )
                  }
                >
                  {t('factory.escapeSend')}
                </button>
              </div>
            </td>
          </tr>
        )}
      </Fragment>
    )
  }

  const line = () => (
    <>
      {shown.flatMap(([host, r]) =>
        r.providers.map((x) => (
          <div
            key={`${host}/${x.key}`}
            className="fac-strip"
            data-provider={x.key}
          >
            <span className={`mark ${providerOut(x).role}`} />
            <span>{providerOut(x).text}</span>
            <span className="grow" />
            <button
              className="sm"
              onClick={() => act(client.call(host, 'factory.providerResume', { key: x.key }))}
            >
              {t('factory.providerResume')}
            </button>
          </div>
        )),
      )}
      {projects
        .filter((p) => p.halted || p.paused)
        .map((p) => (
          <div
            key={`${p.host}/${p.id}`}
            className="fac-strip"
          >
            <span className="mark" />
            <span>
              <b>{p.name}:</b>{' '}
              {[p.halted && t('factory.halted'), p.paused && t('factory.paused')].filter(Boolean).join(' · ')}
            </span>
            <span className="grow" />
            {p.paused && (
              <button
                className="sm"
                onClick={() => act(client.call(p.host, 'factory.resume', { project: p.id }))}
              >
                {t('factory.resumeAuto')}
              </button>
            )}
            {p.halted && (
              <button
                className="sm"
                onClick={() => act(client.call(p.host, 'factory.halt', { project: p.id, on: false }))}
              >
                {t('factory.resume')}
              </button>
            )}
          </div>
        ))}
      <div className="fac-body">
        {form && (
          <EnqueueForm
            client={client}
            pre={pre}
            lists={lists}
            setUp={setUp}
            done={() => setTick((n) => n + 1)}
          />
        )}
        {err && (
          <div
            className="err small"
            role="alert"
          >
            {err}
          </div>
        )}
        {shown.length > 0 && !first && (
          <div className="sec fac-setup">
            <Empty>{t('factory.empty')}</Empty>
            {candidates.map(({ host, p }) => (
              <div
                key={`${host}/${p.id}`}
                className="wsb-h"
              >
                <b>{p.name}</b>
                <span className="dim">{host}</span>
                <span className="grow" />
                {!isRemote && (
                  <button
                    className="sm"
                    onClick={() => setUp(host, p.id)}
                  >
                    {t('factory.setUp')}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {projects.length > 0 && (
          <>
            {projects.map((p) => {
              const pk = `${p.host}/${p.id}`,
                un = unownedOf(p.items),
                rows = laneOrder(p.items).filter((i) => bare !== pk || unowned(i)),
                hd = p.config && headOf(p.items, p.config)
              return (
                <div
                  key={`${p.host}/${p.id}`}
                  className="fac-queue"
                  data-project={p.id}
                >
                  <div className={`fac-qh${p.halted || p.paused ? ' stopped' : ''}`}>
                    <b>{p.name}</b>
                    <span className="dim small">{p.host}</span>
                    {hd ? (
                      <>
                        <span className="dim small">{hd.wip}</span>
                        <span
                          className="dim small"
                          data-week
                        >
                          {hd.week}
                        </span>
                      </>
                    ) : (
                      <span className="badge fac-halted">{t('factory.notSetUp')}</span>
                    )}
                    {un.n > 0 && (
                      <button
                        className="chip"
                        data-unowned
                        aria-pressed={bare === pk}
                        title={t('factory.unownedWhy')}
                        onClick={() => setBare(bare === pk ? '' : pk)}
                      >
                        {t('factory.unowned', un)}
                      </button>
                    )}
                    {p.metrics?.usdPerKept != null && (
                      <span className="dim small">
                        {t('factory.usdPerKept', { usd: `$${p.metrics.usdPerKept.toFixed(2)}` })}
                      </span>
                    )}
                    {p.halted && <span className="badge fac-halted">{t('factory.halted')}</span>}
                    {p.paused && <span className="badge fac-halted">{t('factory.paused')}</span>}
                    {p.config
                      && (['watch', 'decide'] as const).map((k) => (
                        <Fragment key={k}>
                          {isRemote ? ( // a paired device may not write settings (REMOTE_METHODS): the model shown, not picked
                            <span className="dim small">
                              {t(k === 'watch' ? 'factory.watchModel' : 'factory.decideModel')}{' '}
                              {
                                decisionModels(loadout(), p.config![k]?.model, typesafe[p.host]).find(
                                  (o) => o.value === (p.config![k]?.model ?? ''),
                                )?.label
                              }
                            </span>
                          ) : (
                            <Chip
                              prefix={`${t(k === 'watch' ? 'factory.watchModel' : 'factory.decideModel')} `}
                              title={t(k === 'watch' ? 'factory.watchModel' : 'factory.decideModel')}
                              value={p.config![k]?.model ?? ''}
                              options={decisionModels(loadout(), p.config![k]?.model, typesafe[p.host])}
                              onChange={(model) =>
                                act(
                                  client.call(p.host, 'settings.setLocal', {
                                    project: p.id,
                                    patch: { factory: { [k]: { model: model || 'off' } } },
                                  }),
                                )
                              }
                            />
                          )}
                          {k === 'watch' && p.admission && (
                            <span
                              className={`badge${p.admission.admitted ? '' : ' fac-halted'}`}
                              data-admitted={p.admission.admitted}
                            >
                              {p.admission.admitted
                                ? t('factory.admitted', { agree: p.admission.eval!.agree, n: p.admission.eval!.n })
                                : t('factory.shadow')}
                            </span>
                          )}
                        </Fragment>
                      ))}
                    {sameFamily(p.config) && <span className="badge fac-halted">{t('factory.sameFamily')}</span>}
                    <span className="grow" />
                    {p.signoff && (
                      <button
                        className="sm primary"
                        title={p.signoff}
                        onClick={() =>
                          act(client.call(p.host, 'factory.release_signoff', { project: p.id, sha: p.signoff! }))
                        }
                      >
                        {t('factory.signoff', { sha: short(p.signoff) })}
                      </button>
                    )}
                    {!p.halted && (
                      <button
                        className="sm"
                        onClick={() => act(client.call(p.host, 'factory.halt', { project: p.id, on: true }))}
                      >
                        {t('factory.halt')}
                      </button>
                    )}
                    {!isRemote && (
                      <IconButton
                        icon="settings"
                        label={t('factory.settings')}
                        onClick={() => setUp(p.host, p.id)}
                      />
                    )}
                  </div>
                  {rows.length > 0 && (
                    <table className="fac-q">
                      <colgroup>
                        <col style={{ width: 96 }} />
                        <col />
                        <col style={{ width: 110 }} />
                        <col />
                        <col style={{ width: 120 }} />
                        <col style={{ width: 196 }} />
                      </colgroup>
                      <thead>
                        <tr>
                          <th>{t('factory.lane.ticket')}</th>
                          <th>{t('factory.lane.task')}</th>
                          <th title={t('factory.lane.stages')}>{t('factory.lane.stage')}</th>
                          <th>{t('factory.lane.where')}</th>
                          <th>$</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>{rows.map((i) => row(p, i))}</tbody>
                    </table>
                  )}
                </div>
              )
            })}
            {projects.map((p) => (
              <div
                key={`${p.host}/${p.id}`}
                className="sec fac-proj"
              >
                <h4>
                  {p.name} · {p.host}
                </h4>
                {p.config && <div className="dim small fac-metrics">{summary(p.config)}</div>}
                {p.metrics && <div className="dim small fac-metrics">{outcomes(p.metrics)}</div>}
                {p.metrics?.kinds?.length ? <div className="dim small fac-metrics">{kindsLine(p.metrics)}</div> : null}
                {p.route?.kinds.length ? (
                  <div
                    className="dim small fac-metrics"
                    data-route
                  >
                    {routeLine(p.route)}
                  </div>
                ) : null}
                {p.metrics?.watchUsd ? (
                  <div className="dim small fac-metrics">
                    {t('factory.watchUsd', { usd: `$${p.metrics.watchUsd.toFixed(3)}` })}
                  </div>
                ) : null}
                {p.config && !p.items.length && <Empty>{t('factory.lineEmpty')}</Empty>}
                {p.config && (
                  <Lessons
                    client={client}
                    host={p.host}
                    project={p.id}
                    tick={tick}
                    act={act}
                  />
                )}
                {p.log.length > 0 && (
                  <details className="fac-log">
                    <summary className="dim small">{t('factory.log')}</summary>
                    {p.log
                      .slice(-50)
                      .reverse()
                      .map((l) => (
                        // oldest first from hostd: the newest 50, newest first
                        <div
                          key={`${l.key}/${l.run}/${l.ts}/${l.to}`}
                          className="small mono"
                        >
                          <span className="dim">{new Date(l.ts).toLocaleString()}</span> {l.key}
                          {l.run > 1 ? `#${l.run}` : ''} {l.from ?? '·'} → {l.to}
                          {l.reason ? <span className="dim"> {l.reason}</span> : null}
                        </div>
                      ))}
                  </details>
                )}
              </div>
            ))}
          </>
        )}
      </div>
      {ctx && (
        <Menu
          anchor={ctx.at}
          items={ctx.items}
          close={() => setCtx(null)}
        />
      )}
    </>
  )

  const needsView = () => (
    <div className="fac-inbox">
      <div
        className="fac-ilist"
        role="listbox"
        aria-label={t('factory.view.needs')}
      >
        {inbox.map((x) => (
          <button
            key={x.k}
            role="option"
            aria-selected={x === cur}
            className="fac-ii"
            data-row={x.row}
            onClick={() => setSel(x.k)}
          >
            <span className="h">
              <b className="mono">{x.key}</b>
              {x.kind && <span className="fac-kind">{kindName(x.kind)}</span>}
              {x.ts ? <span className="age">{ago(Date.now() - x.ts)}</span> : null}
            </span>
            <span className="why">{x.why}</span>
            <span className="w">{x.where}</span>
          </button>
        ))}
      </div>
      {cur ? (
        <div
          className="fac-det"
          {...cur.attr}
        >
          <div className="dim small fac-dhead">
            {cur.where} · {cur.key}
            {cur.kind ? ` · ${kindName(cur.kind)}` : ''}
            {cur.item && (
              <>
                {' '}
                <Cls i={cur.item} /> <StatePip state={cur.item.state} />{' '}
                <Spent
                  turns={cur.item.turns}
                  cost={cur.item.costUsd}
                />
              </>
            )}
          </div>
          <h3>{cur.why}</h3>
          {err && (
            <div
              className="err small"
              role="alert"
            >
              {err}
            </div>
          )}
          {cur.body()}
        </div>
      ) : (
        <div className="fac-det">
          <Empty>{t('factory.needsEmpty')}</Empty>
        </div>
      )}
    </div>
  )

  const gateView = () =>
    !g ? (
      <div className="fac-body">
        <Empty>{t('factory.gateEmpty')}</Empty>
      </div>
    ) : (
      <div className={`fac-gatev${gate.length > 1 ? ' rail' : ''}`}>
        {gate.length > 1 && (
          <div
            className="fac-ilist"
            role="listbox"
            aria-label={t('factory.view.gate')}
          >
            {gate.map((x) => (
              <button
                key={x.k}
                role="option"
                aria-selected={x === g}
                className="fac-ii"
                data-row={`gate:${x.i.key}`}
                onClick={() => setGsel(x.k)}
              >
                <span className="h">
                  <b className="mono">{x.i.key}</b>
                  <Kind i={x.i} />
                  <span className="age">{ago(Date.now() - x.i.updatedAt)}</span>
                </span>
                <span className="why">{x.i.reason ?? ''}</span>
                <span className="w">{where(x.p)}</span>
              </button>
            ))}
          </div>
        )}
        <div
          className="fac-gl"
          data-gate={g.i.key}
        >
          <div className="wsb-h">
            <Kind i={g.i} />
            <b className="mono">{g.i.key}</b>
            <span className="t">{titleOf(g.i)}</span>
            <StatePip state={g.i.state} />
          </div>
          {err && (
            <div
              className="err small"
              role="alert"
            >
              {err}
            </div>
          )}
          {g.i.writes ? (
            <WriteRows
              ws={g.i.writes}
              off={off[g.k] ?? []}
              toggle={(n) =>
                setOff({
                  ...off,
                  [g.k]: off[g.k]?.includes(n) ? off[g.k]!.filter((x) => x !== n) : [...(off[g.k] ?? []), n],
                })
              }
            />
          ) : (
            <div className="fac-quote">
              <span className="fac-untrusted">{t('factory.untrusted')}</span>
              <pre>{g.i.prompt}</pre>
            </div>
          )}
          {/* a ticket's kind is its Kind line; an FP-<n>'s the human's here; a write batch has none */}
          {!g.i.writes && (
            <div>
              <span className="fac-lab">{t('factory.kind')}</span>
              {g.i.url ? (
                <div>
                  {kindName(g.i.kind)}{' '}
                  <a
                    className="link small"
                    href={g.i.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t('factory.openTicket')}
                  </a>
                </div>
              ) : (
                <div className="fac-choices">
                  {kindsFor(g.p.config).map((x) => (
                    <button
                      key={x}
                      className="fac-choice"
                      aria-pressed={(kinds[g.k] ?? g.i.kind) === x}
                      onClick={() => setKinds({ ...kinds, [g.k]: x })}
                    >
                      {kindName(x)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {!g.i.writes && (
            <div>
              <span className="fac-lab">{t('factory.class')}</span>
              <div className="fac-choices">
                {classNames(g.p.config).map((x) => (
                  <button
                    key={x}
                    className="fac-choice"
                    data-class={x}
                    aria-pressed={(classes[g.k] ?? g.i.class) === x}
                    onClick={() => setClasses({ ...classes, [g.k]: x })}
                  >
                    {x}
                  </button>
                ))}
              </div>
            </div>
          )}
          <input
            aria-label={t('factory.note')}
            placeholder={t('factory.note')}
            {...note(g.k)}
          />
          <div className="fac-verd">
            <div
              className="fac-acts"
              data-verdicts
            >
              {verdicts(g).map((v) => (
                <button
                  key={v}
                  className="sm"
                  onClick={() => verdict(g, v)}
                >
                  {t(`factory.${v}`)}
                  <kbd>{v[0]!.toUpperCase()}</kbd>
                </button>
              ))}
              <ViewButtons
                host={g.p.host}
                i={g.i}
                names={g.p.views}
                act={act}
                client={client}
              />
              <span className="grow" />
              {g.i.writes && (
                <span className="dim small">
                  {t('factory.writes.checked', { n: checked(g).length, of: g.i.writes.length })}
                </span>
              )}
              <button
                className="sm primary"
                disabled={!!g.i.writes && !checked(g).length}
                onClick={prim(() => verdict(g, 'go'))}
              >
                {t(g.i.writes ? 'factory.writes.apply' : 'factory.enqueue')}
                <kbd>{kbd('↵')}</kbd>
              </button>
            </div>
            {!g.i.writes && <div className="dim small">{t('factory.researchHint', { key: g.i.key })}</div>}
          </div>
        </div>
        <div className="fac-gr">
          <div>
            <span className="fac-lab">{t('factory.whyHere')}</span>
            <div>{g.i.writes ? [...new Set(g.i.writes.map((w) => w.why))].join('; ') : (g.i.reason ?? '—')}</div>
            {g.i.writes && g.i.reason && <div className="dim small">{g.i.reason}</div>}
          </div>
          {g.i.writes && <div className="dim small">{t('factory.writes.after')}</div>}
          {g.i.spawnedFrom && (
            <div>
              <span
                className="badge fac-link"
                data-link="from"
              >
                {t('factory.from', { key: g.i.spawnedFrom })}
              </span>
            </div>
          )}
          <div className="dim small">{where(g.p)}</div>
        </div>
      </div>
    )

  const count = fv === 'needs' ? inbox.length : fv === 'gate' ? gate.length : 0
  return (
    <section
      className="work factory"
      aria-label={t('factory.title')}
    >
      <div
        className="bar work-bar"
        data-tauri-drag-region
      >
        <span className="crumb">
          <b>{fv === 'line' ? t('factory.title') : t(`factory.view.${fv}`)}</b>{' '}
          <span className="dim">
            {count ? `${count} · ` : ''}
            {t('work.allHosts')}
          </span>
        </span>
        <span className="grow" />
        {fv === 'line' && (
          <>
            {inbox.length > 0 && (
              <button
                className="sm fac-need"
                onClick={() => go('needs')}
              >
                {t('factory.view.needs')} {inbox.length}
                <kbd>N</kbd>
              </button>
            )}
            <button
              className="sm"
              disabled={!projects.some((p) => !p.halted)}
              onClick={() =>
                act(
                  Promise.all(
                    projects
                      .filter((p) => !p.halted)
                      .map((p) => client.call(p.host, 'factory.halt', { project: p.id, on: true })),
                  ),
                )
              }
            >
              {t('factory.haltAll')}
            </button>
            <button
              className="sm primary"
              aria-expanded={form}
              onClick={() => setForm((f) => !f)}
            >
              {t('factory.putOnGate')}
              <kbd>G</kbd>
            </button>
          </>
        )}
        {fv === 'needs' && !phone && (
          <span className="dim small">
            <kbd>J</kbd>
            <kbd>K</kbd> {t('factory.nextPrev')}
          </span>
        )}
        <IconButton
          icon="x"
          label={`${t('settings.close')} (esc)`}
          onClick={close}
        />
      </div>
      {phone && fv !== 'needs' && (
        <div
          className="work-chips"
          role="group"
          aria-label={t('factory.title')}
        >
          {(['line', 'gate', 'decisions'] as const).map((v) => (
            <button
              key={v}
              className="chip"
              aria-pressed={v === fv}
              onClick={() => go(v)}
            >
              {t(`factory.view.${v}`)}
            </button>
          ))}
        </div>
      )}
      {fv === 'line' ? (
        line()
      ) : fv === 'needs' ? (
        needsView()
      ) : fv === 'gate' ? (
        gateView()
      ) : (
        <Decisions
          client={client}
          projects={projects}
          tick={tick}
        />
      )}
    </section>
  )
}

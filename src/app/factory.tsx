/** @jsxImportSource react */
// The Factory screen (overlay "factory"), in views (fv, picked in the sidebar's Factory rows): Line, each project's
// queue, one row per ticket (lane.ts), its title to the ticket page, Answer opening its Needs you entry in place; Needs you, a list with the picked entry's detail; the Gate, one proposal at a time; Decisions.
// Every connected host's factory line (factory.list, polled while open), by
// project: its items with their state, turns, $ and why they are where they are, the andon (factory.halt), the human's
// answers to a waiting item (factory.resolve), and the log. Needs you, on top: each item waiting for the human, asking
// (its builder's question, answered here through session.answer) or with a watchdog note, with why. Enqueueing is by key, through the readiness card
// (EnqueueForm, factory.ready): the ticket's facts and the brief the builder gets, read before it goes. A project's line
// is set up on its host's Factory settings page (setUp, the project picked). Each project's outcomes line (factory.metrics):
// its held rate always with its interval, never a bare percentage. The Gate: each proposal (a line agent's, untrusted
// text shown to read, never run) with its source and why it did not pass by itself, and the human's verdict on it. A
// document kind's delivered item waits in Needs you with its document (the agent's markdown, rendered as a chat's, never
// run) for the human's accept or reject (factory.accept). A builder's question to the human (factory.ask, untrusted
// text) waits there too, for the human's answer (factory.answer); one to a role shows in its row and the log. So does a
// builder's dispute of a criterion (untrusted why, the reviewer's evidence) for keep or drop (factory.dispute), and a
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
import { useEffect, useReducer, useRef, useState } from 'react'

import { decisionValue } from '../client/factory-keys.ts'
import { andon, candidateOf, lineStats, needsHuman } from '../client/lane.ts'
import { decisionModels } from '../client/models.ts'
import { FLASH_MS, noteMotion } from '../client/motion.ts'
import { state, msg } from '../client/store.ts'
import { heldOf, notePulses, pollLoads, type Loads } from '../client/system.ts'
import { FACTORY_FALLBACK_MS, onFactory } from '../client/ticket-lane.ts'
import { feed } from '../client/views.ts'
import { t } from '../i18n/index.ts'
import {
  GATE,
  type FactoryItem,
  type FactoryKind,
  type FactoryMetrics,
  type FactoryRoute,
  type Result,
  type Session,
  type ProjectId,
} from '../protocol.ts'
import { Decisions } from './factory-decisions.tsx'
import { factoryGate, type GateModel, type GateActions } from './factory-gate.tsx'
import { beltOn, lineRow, factoryLine, type LineModel, type LineActions } from './factory-line.tsx'
import { inboxOf, factoryNeeds, type NeedsModel, type NeedsActions } from './factory-needs.tsx'
import { GATE_KEYS, Legend, LineHead, projectsOf, type FactoryProject } from './factory-parts.tsx'
import { useBelt } from './hooks/use-belt.ts'
import { useFlip } from './hooks/use-flip.ts'
import { lineMenu } from './items/factory.ts'
import { keyOf, letter } from './keys.ts'
import type { Client } from './modals.tsx'
import { loadout } from './models.tsx'
import { usePhone } from './phone.tsx'
import { isRemote } from './tauri.ts'
import type { Anchor, MenuItems } from './ui/menu.tsx'
import { IconButton } from './ui/ui.tsx'

export interface Enqueue {
  host: string
  project: string
  key: string
} // host, project: "" when not settled
export type Lists = Record<string, Result<'factory.list'>> // by host

export type SetUp = (host: string, project: string) => void

export type FactoryView = 'line' | 'needs' | 'gate' | 'decisions'
// What the sidebar shows under Factory: the counts and the first set-up project (its settings).
export interface FactoryCounts {
  needs: number
  gate: number
  first?: { host: string; id: string }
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
  const [legend, setLegend] = useState(false) // the legend popover (? in the bar)
  const [gsel, setGsel] = useState('') // the Gate: the picked proposal's k
  const [answering, setAnswering] = useState('') // Line: the row whose Needs you entry is open under it, its k
  const [bare, setBare] = useState('') // Line: the project (host/id) showing only its runs with no initiative
  const phone = usePhone() // the sidebar's view rows are not there: chips under the bar (Needs you is a tab of its own)
  const box = useRef<HTMLElement>(null)
  useFlip(box)
  // Line: a held row whose escaped defect is being told (factory.escape), its k, and the reason typed (required)
  const [escaping, setEscaping] = useState({ k: '', why: '' })
  const [drag, setDrag] = useState('') // Line: what is dragged, a queued row's k or a backlog chip
  const [over, setOver] = useState<{ k: string; after: boolean } | null>(null) // Line: the row a drag is over
  const dragTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined) // Line: a chip's drag, set after dragstart
  const [ctx, setCtx] = useState<{ at: Anchor; items: MenuItems; k?: string } | null>(null) // Line: a row's acts, by right-click or ⋯ (k: the row's)
  const [insp, setInsp] = useState('') // Line: the inspector open, a row's k or a release's rel:<host>/<project>
  const connected = () => state.hosts.filter((h) => h.connected).map((h) => h.name)
  const up = connected()
  const [typesafe, setTypesafe] = useState<Record<string, string | undefined>>({}) // each host's TypeSafe model (HostSettings.typesafe), for the pickers; read with each poll
  // Each host's list as it comes (a slow host holds back no other); again when hostd says a line changed, else the next
  // poll once all answered.
  useEffect(() => onFactory(client, () => setTick((n) => n + 1)), [])
  // Each connected host's machine while the screen is open, for the Line's host board.
  const [loads, setLoads] = useState<Loads>({})
  useEffect(() => pollLoads(client.call, connected, setLoads), [])
  useEffect(() => {
    let live = true,
      timer: Timer | undefined
    void Promise.all(
      up.flatMap((h) => [
        client.call(h, 'factory.list', {}).then(
          (r) =>
            live
            && (feed(h, r.items),
            setLists((m) => (notePulses(h, m[h]?.items, r.items), noteMotion(h, m[h], r), { ...m, [h]: r }))),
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
  const resolve = (host: string, k: string, project: ProjectId, key: string, to: 'queued' | 'pr' | 'dropped') => {
    if (to === 'pr') setGoing(k) // requeue and drop are quick; their refusal while a PR is made is said
    return act(client.call(host, 'factory.resolve', { project, key, to })).finally(() =>
      setGoing((g) => (g === k ? '' : g)),
    )
  }

  // A project shows while its line is set up, has items or is halted; its name from the host's list.
  const shown = Object.entries(lists).filter(([host]) => up.includes(host))
  const projects = projectsOf(shown, metrics, routes)
  // the inspected item gone from the line (dropped, its host down): its inspector closes
  const inspOn = projects.some(
    (p) => insp === `rel:${p.host}/${p.id}` || p.items.some((i) => `${p.host}/${p.id}/${i.key}` === insp),
  )
  useEffect(() => void (insp && !inspOn && setInsp('')), [insp, inspOn])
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
  const inbox = inboxOf(
    { client, notes, going, needs, ruling, lost, proposed },
    { openChat, setNotes, act, resolve, chatOf, prim, note, clear, where },
  )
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
  // The view's keys, never while typing (⌘↵ there too): ? the legend; Line N, G; Needs you J, K; the Gate K, D, C, R.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      // Only from the Factory itself or nothing focused: ⌘↵ in a sidebar field is not the Factory's.
      if (
        e.defaultPrevented
        || el?.closest?.('.menu, .modal, .q-card')
        || (el?.closest && el.tagName !== 'BODY' && !el.closest('.factory, .fac-insp')) // the inspector: in body
      )
        return
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') return primary && (e.preventDefault(), void primary())
      if (e.metaKey || e.ctrlKey || e.altKey || el?.isContentEditable || el?.matches?.('input, textarea, select'))
        return
      const k = letter(e)
      if (keyOf(e) === '?' || (e.shiftKey && e.code === 'Slash'))
        fv === 'line' // the Line's legend is in its right column
          ? globalThis.document?.querySelector<HTMLElement>('[data-legend-box]')?.focus()
          : setLegend((v) => !v)
      else if (fv === 'line' && k === 'n') go('needs')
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

  const stats = lineStats(
    shown.map(([, r]) => r),
    shown.flatMap(([h]) => metrics[h] ?? []),
  )
  // the belt runs with the line, while the Line shows one (its cards' and the release candidates')
  const stopped = andon(stats).stopped
  // the andon's band sweeps out only as the line goes from stopped to running here (it was showing), not on a first read
  const wasStopped = useRef(stopped),
    [outAt, setOutAt] = useState(0)
  useEffect(() => {
    if (wasStopped.current && !stopped) setOutAt(Date.now())
    wasStopped.current = stopped
  }, [stopped])
  const [, redraw] = useReducer((n: number) => n + 1, 0) // a motion's end with no read to redraw it (a stamp's)
  useBelt(
    box,
    !stopped,
    fv === 'line'
      ? projects.reduce((n, p) => n + p.items.filter((i) => beltOn(i, p, stopped)).length, 0)
          + projects.filter((p) => candidateOf(p.items).length).length
      : 0,
  )
  // The Line's menu (⋯ in its bar): the acts its bar and the projects' header rows had.
  const halt = (ps: FactoryProject[], on: boolean) =>
    act(Promise.all(ps.map((p) => client.call(p.host, 'factory.halt', { project: p.id, on }))))
  const menu = () =>
    lineMenu(
      { projects, needs: inbox.length, form, bare, remote: isRemote },
      {
        go,
        toggleForm: () => setForm((f) => !f),
        halt,
        resumeAuto: (p) => act(client.call(p.host, 'factory.resume', { project: p.id })),
        setBare,
        setUp,
        models: (p, k) => decisionModels(loadout(), p.config?.[k]?.model, typesafe[p.host]),
        setModel: (p, k, model) =>
          act(
            client.call(p.host, 'settings.setLocal', {
              project: p.id,
              patch: { factory: { [k]: { model: decisionValue(false, model) } } },
            }),
          ),
      },
    )
  const lineModel = (): LineModel => ({
    client,
    pre,
    lists,
    err,
    tick,
    form,
    answering,
    bare,
    escaping,
    drag,
    over,
    dragTimer,
    ctx,
    insp,
    shown,
    loads,
    projects,
    candidates,
    first,
    inbox,
    needK,
    gateK,
    stats,
    bandOut: !stopped && Date.now() - outAt < FLASH_MS,
  })
  const lineActs = (): LineActions => ({
    go,
    openChat,
    openTicket,
    setUp,
    setTick,
    setGsel,
    setAnswering,
    setBare,
    setEscaping,
    setDrag,
    setOver,
    setCtx,
    setInsp,
    redraw,
    act,
    chatOf,
    row,
  })
  const row = (p: FactoryProject, i: FactoryItem, compact?: boolean, depth?: number) =>
    lineRow(p, i, lineModel(), lineActs(), compact, depth)

  const line = () => factoryLine(lineModel(), lineActs())

  const needsModel = (): NeedsModel => ({ client, err, notes, going, needs, ruling, lost, proposed, inbox, cur })
  const needsActs = (): NeedsActions => ({ openChat, setNotes, setSel, act, resolve, chatOf, prim, note, clear, where })
  const needsView = () => factoryNeeds(needsModel(), needsActs())

  const gateModel = (): GateModel => ({ err, kinds, classes, off, gate, g })
  const gateActs = (): GateActions => ({
    setKinds,
    setClasses,
    setOff,
    setGsel,
    prim,
    note,
    where,
    checked,
    verdict,
    verdicts,
  })
  const gateView = () => factoryGate(gateModel(), gateActs())

  const count = fv === 'needs' ? inbox.length : fv === 'gate' ? gate.length : 0
  return (
    <section
      ref={box}
      className="work factory"
      aria-label={t('factory.title')}
    >
      <div
        className="bar work-bar"
        data-tauri-drag-region
      >
        {fv === 'line' ? (
          <>
            <LineHead
              s={stats}
              needs={inbox.length}
              go={go}
              names={projects.map((p) => p.name).join(', ')}
              slots={shown.map(([h, r]) => `${h} ${heldOf(r.slots)}/${r.slots.wip ?? '–'}`).join(' · ')}
            />
            <IconButton
              icon="more"
              label={t('menu.more')}
              aria-haspopup="menu"
              data-line-menu
              onClick={(e) => setCtx({ at: e.currentTarget.getBoundingClientRect(), items: menu() })}
            />
          </>
        ) : (
          <>
            <span className="crumb">
              <b>{t(`factory.view.${fv}`)}</b>{' '}
              <span className="dim">
                {count ? `${count} · ` : ''}
                {t('work.allHosts')}
              </span>
            </span>
            <span className="grow" />
            {fv === 'needs' && !phone && (
              <span className="dim small">
                <kbd>J</kbd>
                <kbd>K</kbd> {t('factory.nextPrev')}
              </span>
            )}
            <span className="fac-key-at">
              <button
                className="sm ghost"
                title={t('factory.legend.title')}
                aria-label={t('factory.legend.open')}
                aria-haspopup="dialog"
                aria-expanded={legend}
                onClick={() => setLegend((v) => !v)}
              >
                ?
              </button>
              {legend && <Legend close={() => setLegend(false)} />}
            </span>
          </>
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

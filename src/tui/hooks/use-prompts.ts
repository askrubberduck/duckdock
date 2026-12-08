import { type KeyEvent } from '@opentui/core'
import { useRef, useState, useEffect } from 'react'

import { handoffOf, handoffProject, type HandoffAt } from '../../client/handoff.ts'
import { addHostRule, alwaysDraft, alwaysWords, firstCut } from '../../client/rules-edit.ts'
import { loadStatus } from '../../client/scope.ts'
import {
  rows,
  sessionOf,
  pendingApproval,
  selectedRow,
  pendingQuestion,
  waitingAfter,
  state,
  type Key,
  notify,
  wsLabel,
} from '../../client/store.ts'
import { planOf, type PlanAct, answerPlan, answerParams, answersOf, alwaysOf, ANSWER_KEY } from '../../client/tools.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type Question } from '../../protocol.ts'
import { hostPick } from '../host-pick.ts'
import { editRule } from '../items/permissions.ts'
import { type Pop } from '../items/pop.ts'
import { askDetail, CONFIRM_DELAY, latin } from '../keys.ts'
import { run } from '../nav.ts'
import { type Chat } from './use-chat.ts'
import { type ChatForm } from './use-form.tsx'
import { type Nav } from './use-nav.ts'

type PromptsModel = Pick<Chat, 'pending' | 'quest' | 'thePlan'>
  & Pick<Nav, 'at' | 'cur' | 'focus' | 'focusOn' | 'focusRef' | 'pickChat' | 'pop' | 'popRef' | 'setPop' | 'view'> & {
    call: Client['call']
    late: { openForm: ChatForm['openForm'] }
  }
// The approval and question prompts: which one shows, its state, and the keys that answer it.
export function usePrompts(m: PromptsModel) {
  const { at, call, cur, focus, focusOn, focusRef, pending, pickChat, pop, popRef, quest, setPop, thePlan, view } = m
  // Its prompt answers it only while the main view shows the chat it waits in, not under the workspaces panel (a: add project).
  const asking = !!pending && ((view === 'chats' && focus !== 'ws') || !at)
  // Chats waiting for the human (waits), less the one whose prompt is on screen: the approval line over the status line.
  const questing = !!quest && ((view === 'chats' && focus !== 'ws') || !at) // its question, the same way
  // !: the approvals waiting anywhere, round from the selected chat (store.ts waitingAfter), less those answered here
  // (hostd's resolve is on its way).
  const answered = useRef(new Set<string>())
  const pendList = () =>
    waitingAfter(state.selected).flatMap((x) => {
      const p = pendingApproval(x.key)
      return p && !answered.current.has(p.id) ? [{ key: x.key, p }] : []
    })
  // The chats waiting for the human, round from the selected one: the line's count and what ! goes to. Out: an
  // approval answered here, the open chat whose prompt is on screen, and the open chat that only owes a reply (an
  // owed reply can wait for days: its ! is the composer's shell mode).
  const owesOnly = (k: Key) => {
    const s = sessionOf(k)
    return !!s?.owes && s.status !== 'needs-approval'
  }
  const waitList = () =>
    waitingAfter(state.selected, asking || questing || (cur && owesOnly(cur.key)) ? cur?.key : undefined).filter(
      (x) => {
        const p = pendingApproval(x.key)
        return !(p && answered.current.has(p.id))
      },
    )
  const waiting = waitList()
  // The chat that ! opens: the first approval, else the first chat waiting.
  const next = () => {
    const l = waitList()
    return (l.find((x) => pendingApproval(x.key)) ?? l[0])?.key
  }
  // !: the approval on the notice line, in full: its line, and one with what the question leaves out.
  const apRow = pop?.k === 'approve' ? rows().find((x) => x.key === pop.key) : undefined
  const apReq = apRow && pendingApproval(apRow.key)
  const apMore = apReq ? askDetail(apReq.tool, apReq.input) : ''
  const lift = apReq ? (apMore ? 2 : 1) : waiting.length ? 1 : 0 // the approval line's rows
  // The approval prompt, in the composer's place while the chat asks: its request and chat, the last key or paste it
  // took (an answer needs CONFIRM_DELAY of quiet before it: typing meant for the composer is not one), whether ↑↓
  // moved in it (enter answers only then: a stray enter does not), answered yet, and the highlighted answer (a ref
  // too: keys in one burst run before the next render).
  const promptId = asking ? pending.id : ''
  const prompt = useRef({ id: '', key: '', at: 0, moved: false, done: false })
  const pickRef = useRef(0)
  if (prompt.current.id !== promptId)
    ((prompt.current = { id: promptId, key: cur?.key ?? '', at: Date.now(), moved: false, done: false }),
      (pickRef.current = 0))
  const [pick, setPick] = useState(0)
  useEffect(() => setPick(0), [promptId])
  // The question prompt, one question at a time: i its index, the answers so far, the highlight, what multi toggled,
  // other: this one's answer is typed ("Other…", typed: it so far) in a field of its own, never the composer, whose
  // draft is stored and shared and must not hold a secret; moved, at and done as the approval's. Rendered from the
  // ref (keys in one burst), set re-renders.
  const qId = questing ? quest.id : ''
  const qRef = useRef({
    id: '',
    key: '',
    i: 0,
    answers: [] as string[][],
    pick: 0,
    sel: [] as number[],
    other: false,
    typed: '',
    moved: false,
    at: 0,
    done: false,
  })
  if (qRef.current.id !== qId || (!!qId && qRef.current.key !== cur?.key))
    // one question's id may recur in another chat
    qRef.current = {
      id: qId,
      key: cur?.key ?? '',
      i: 0,
      answers: [],
      pick: 0,
      sel: [],
      other: false,
      typed: '',
      moved: false,
      at: Date.now(),
      done: false,
    }
  const [, setQTick] = useState(0)
  const setQ = (o: Partial<typeof qRef.current>) => (Object.assign(qRef.current, o), setQTick((n) => n + 1))
  // A rule from this request for its host (items/permissions.ts editRule); saved, it answers the request.
  function rule(
    r: NonNullable<ReturnType<typeof selectedRow>>,
    ask: { id: string; tool: string; input: unknown; prefix?: string[] },
  ) {
    const w = alwaysWords(ask.tool, ask.input),
      keep = firstCut(w, ask.prefix)
    editRule(
      alwaysDraft(w, keep, 'allow'),
      (x) =>
        addHostRule(call, r.host.name, x).then(
          () =>
            x.decision !== 'ask'
            && call(r.host.name, 'session.approve', { session: r.session.id, id: ask.id, decision: x.decision }),
        ),
      { clock: Date.now, setPop, say: notify },
      keep < w.words.length ? t('perm.alwaysProposed') : undefined,
    )
  }
  // "Always": the agent's grant till its session ends (named) or a rule, a choice of the two; only one: that one.
  function alwaysAsk(
    r: NonNullable<ReturnType<typeof selectedRow>>,
    a: { id: string; tool: string; input: unknown; always?: string; prefix?: string[] },
    grant: () => unknown,
    up?: Pop,
  ) {
    const o = alwaysOf(a)
    if (!o.session || !o.rule) return o.session ? grant() : o.rule && rule(r, a)
    setPop({
      k: 'choose',
      at: Date.now(),
      title: t('ap.always'),
      text: t('tui.ask.alwaysPick', { scope: a.always! }),
      hint: t('tui.ask.alwaysKeys'),
      opts: { '1': grant, '2': () => rule(r, a) },
      ...(up && { up }),
    })
  }
  // Only a deliberate key answers: y n s a (s: deny and stop; N: never, where hostd names always's scope) or a digit,
  // its place in answersOf (always: until the agent session ends, or a rule; a plan's 3 hands off, then c or w), or
  // enter after ↑↓.
  // Other typing, a held (repeat) key and a bare enter are dropped. false: not the prompt's key (esc, tab, ctrl keys go
  // on as anywhere). ponytail: a terminal that sends no repeat flag cannot mark a held y; the quiet wait covers it.
  const answerKeys = (p?: Parameters<typeof answersOf>[0]) =>
    answersOf(p)
      .map((a) => ANSWER_KEY[a])
      .join('')
  function promptKey(id: string, c: string, repeat: boolean): boolean {
    const p = prompt.current,
      plain = thePlan === undefined,
      keys = plain ? answerKeys(pending) : 'yn',
      n = Math.max(3, keys.length),
      answers = answersOf(pending)
    if (id === 'up' || id === 'down')
      return ((p.moved = true), setPick((pickRef.current = (pickRef.current + (id === 'up' ? n - 1 : 1)) % n)), true)
    if (!c && id !== 'return') return false
    const now = Date.now(),
      quiet = now - p.at >= CONFIRM_DELAY
    p.at = now // every key it takes restarts the wait, so slow typing ("data") never answers
    const i = repeat
      ? -1
      : c
        ? Math.max(keys.indexOf(latin(c)), '123456789'.slice(0, n).indexOf(c))
        : p.moved
          ? pickRef.current
          : -1
    if (i < 0 || !quiet || p.done) return true
    // This render's chat and request may be stale within a burst (the finder opened another chat, esc left): live state.
    const r = selectedRow()
    if (focusRef.current !== 'composer' || popRef.current || r?.key !== p.key || pendingApproval(r.key)?.id !== p.id)
      return true
    const ask = pendingApproval(r.key),
      plan = planOf(ask)
    if (ask && plan !== undefined) {
      // A failed answer leaves the approval waiting: the prompt answers again.
      const act = (a: PlanAct) => (
        (p.done = true),
        run(answerPlan(call, r.host.name, r.session, p.id, a, '').catch((e) => ((p.done = false), Promise.reject(e))))
      )
      // The place, then the new-chat form there with the plan; nothing starts, so the prompt answers again (a cancel).
      // The choice closed meanwhile: no form.
      const handTo = async (at: HandoffAt) => {
        if (p.done) return
        p.done = true
        const open = popRef.current
        try {
          const { host, project } = handoffProject(r.host.name, r.session, at) ?? {
            host: r.host.name,
            project: r.session.workspace.projectId,
          }
          // awaited always: the form must not nest under the choice (Esc there closes it)
          const w = await (at === 'chat'
            ? r.session.workspace
            : call(host, 'workspace.create', { project, mode: 'worktree' }))
          await loadStatus(call, host).catch(() => {}) // for the form's agent (openForm)
          if (popRef.current !== open) return
          setPop(null)
          m.late.openForm('new', undefined, undefined, undefined, {
            h: handoffOf(r.host.name, r.session, plan, ask),
            host,
            workspace: w.id,
            project,
            label: wsLabel(w),
          })
        } finally {
          p.done = false
        }
      }
      if (i < 2) return (act(i ? 'deny' : 'approve'), true)
      return (
        setPop({
          k: 'choose',
          at: Date.now(),
          text: t('tui.handoffAsk'),
          hint: t('tui.handoffKeys'),
          opts: {
            c: () => handTo('chat'),
            w: () => handTo('workspace'),
            h: () => {
              const h = hostPick(r.host.name, r.session, (host, project) => handTo({ host, project }), 'ap.hostTo')
              return typeof h === 'string' ? notify(`✕ ${h}`) : setPop(h)
            },
          },
        }),
        true
      )
    }
    const go = () => (
      (p.done = true),
      call(r.host.name, 'session.approve', { session: r.session.id, id: p.id, ...answerParams(answers[i]!) })
    )
    if (answers[i] === 'always') alwaysAsk(r, pendingApproval(r.key)!, () => run(go()))
    else void run(go()) // the prompt stays until hostd resolves it (done): a second key does nothing
    return true
  }
  // The question prompt's keys: ↑↓ move, space toggles (multi), enter after ↑↓ (or space) picks and goes on, the last
  // one sending them all; a digit is its row's ↑↓ and enter at once (a toggle when multi); esc declines (not an
  // interrupt). As the approval's, only CONFIRM_DELAY after the last key.
  function questionKey(id: string, c: string, repeat: boolean): boolean {
    const q = qRef.current,
      qq = quest!.questions[q.i]!,
      n = qq.options.length + (qq.custom ? 1 : 0)
    if (id === 'up' || id === 'down')
      return (setQ({ moved: true, pick: (q.pick + (id === 'up' ? n - 1 : 1)) % n }), true)
    if (!c && id !== 'return' && id !== 'escape') return false
    const now = Date.now(),
      quiet = now - q.at >= CONFIRM_DELAY
    if (c !== ' ' && !(qq.multi && /^[1-9]$/.test(c))) q.at = now // a toggle needs the wait but restarts none: enter right after it confirms
    if (repeat || !quiet || q.done) return true
    if (id === 'escape') return (answerQ(null), true)
    const toggle = (j: number) =>
      setQ({ moved: true, pick: j, sel: q.sel.includes(j) ? q.sel.filter((x) => x !== j) : [...q.sel, j] })
    if (c === ' ' && qq.multi && q.pick < qq.options.length) return (toggle(q.pick), true)
    const d = /^[1-9]$/.test(c) && +c <= n ? +c - 1 : -1
    if (d >= 0 && qq.multi && d < qq.options.length) return (toggle(d), true)
    if (d < 0 && (id !== 'return' || !q.moved)) return true
    const pick = d < 0 ? q.pick : d
    if (pick === qq.options.length) return (setQ({ other: true, typed: '', pick }), focusOn('composer'), true)
    if (qq.multi && !q.sel.length) return true // nothing ticked: no answer yet
    nextQ(qq.multi ? ticked(qq, q.sel) : [qq.options[pick]!.label])
    return true
  }
  const ticked = (qq: Question, sel: number[]) => qq.options.filter((_, j) => sel.includes(j)).map((o) => o.label)
  // "Other…"'s enter: the typed answer (a multi one keeps its ticks); again before it is through, nothing.
  function otherAnswer() {
    const q = qRef.current,
      qq = quest?.questions[q.i],
      value = q.typed.trim()
    if (!qq || !q.other || !value || q.done) return
    nextQ(qq.multi ? [...ticked(qq, q.sel), value] : [value])
  }
  function nextQ(a: string[]) {
    const q = qRef.current,
      answers = [...q.answers, a]
    if (answers.length < quest!.questions.length)
      return void setQ({
        answers,
        i: q.i + 1,
        pick: 0,
        sel: [],
        other: false,
        typed: '',
        moved: false,
        at: Date.now(),
      })
    answerQ(answers)
  }
  function answerQ(answers: string[][] | null) {
    // Live state, as the approval's: the burst may have left the chat.
    const q = qRef.current,
      r = selectedRow()
    if (focusRef.current !== 'composer' || popRef.current || r?.key !== q.key || pendingQuestion(r.key)?.id !== q.id)
      return
    q.done = true
    void run(
      call(r.host.name, 'session.answer', { session: r.session.id, id: q.id, answers }).catch(
        (e) => ((q.done = false), Promise.reject(e)),
      ),
    )
  }
  const approveAt = (y?: { key: Key; p: { id: string } }) =>
    setPop(y ? { k: 'approve', key: y.key, id: y.p.id, at: Date.now() } : null)
  // The notice line's keys, as the prompt's (y a n, 1 2 3: a deliberate one, CONFIRM_DELAY after it showed); then the
  // next one waiting, or back where the focus was. enter opens the chat, ! the next one, esc leaves.
  function approveKey(pop: Extract<Pop, { k: 'approve' }>, id: string, k: KeyEvent, c: string) {
    const l = pendList(),
      i = l.findIndex((y) => y.p.id === pop.id)
    if (id === 'escape') return setPop(null)
    if (id === 'meta+!') return l.length > 1 && approveAt(l[(i + 1) % l.length])
    if (id === 'return') return (setPop(null), pickChat(pop.key), focusOn('composer'))
    const now = Date.now(),
      quiet = now - pop.at >= CONFIRM_DELAY
    if (c) pop.at = now // every key restarts the wait, as the prompt's: a held y (no repeat flag) never reaches the next one
    const r = rows().find((x) => x.key === pop.key)
    const p = r && pendingApproval(r.key),
      keys = answerKeys(p)
    const n =
      c && !k.repeated && k.eventType !== 'repeat'
        ? Math.max(keys.indexOf(latin(c)), '123456789'.slice(0, keys.length).indexOf(c))
        : -1
    if (n < 0 || !quiet || !r || !p || p.id !== pop.id) return
    const ap = pop.id
    const go = () => (
      answered.current.add(ap),
      call(r.host.name, 'session.approve', { session: r.session.id, id: ap, ...answerParams(answersOf(p)[n]!) }).catch(
        (e) => (answered.current.delete(ap), Promise.reject(e)),
      )
    )
    const ans = answersOf(p)[n]
    if (ans === 'stop' && planOf(p) !== undefined) return // a plan keeps its own answers
    if (ans === 'always') return alwaysAsk(r, p, () => run(go().then(() => approveAt(pendList()[0]))), pop)
    void run(go())
    approveAt(l.filter((y) => y.p.id !== ap)[0])
  }

  return {
    asking,
    questing,
    waiting,
    next,
    apRow,
    apReq,
    apMore,
    lift,
    prompt,
    pick,
    qRef,
    setQ,
    promptKey,
    questionKey,
    otherAnswer,
    pendList,
    approveAt,
    approveKey,
  }
}
export type Prompts = ReturnType<typeof usePrompts>

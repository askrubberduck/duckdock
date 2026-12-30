import { askForeman, doAct, sendTold } from '../../client/factory/act.ts'
import {
  adviceLine,
  advisedFirst,
  foremanOf,
  type Foreman,
  type Told,
  type Views,
} from '../../client/factory/foreman.ts'
import {
  dropAsk,
  failedReview,
  needText,
  titleOf,
  type PlainAct,
  type ResolveAct,
  whyLine,
} from '../../client/factory/lane.ts'
import { notify } from '../../client/notices.ts'
import { type LaneData } from '../../client/tickets/lane.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { actsOf, type FactoryItem, foremanKind, needOf, type Result, waitOf, type WaitOf } from '../../protocol.ts'
import { askAnswer } from '../cards.tsx'
import { cut } from '../keys.ts'
import { hasActs, keyWords, needActs, type NeedAct, RESOLVE_KEYS, resolveKeys, stepKeys } from '../ticket-page.ts'
import { closeBoth, sure, type Cur, type Pop, type Run, type SetPop } from './pop.ts'

// ^a: the chat's needs-you answer (client/factory/lane.ts needOf), as /factory gives it; the builder's own question is the
// composer's already. false: nothing to answer (^a stays the composer's line start).
export function laneAnswer(
  { cur, lane, mainW, now }: { cur: Cur | undefined; lane: LaneData | null | undefined; mainW: number; now: number },
  {
    setPop,
    call,
    run,
    focusOn,
    laneBump,
    show = setPop,
  }: {
    setPop: SetPop
    call: Client['call']
    run: Run
    focusOn: (f: 'composer') => void
    laneBump: () => unknown
    show?: (p: Extract<Pop, { k: 'choose' }>) => void // where the choice itself goes: a page built again
  },
): boolean {
  const i = lane?.item,
    n = lane?.pin.need
  if (!cur || !i || !n || n.kind === 'watch' || n.kind === 'push') return false
  if (n.kind === 'approval') return (focusOn('composer'), true)
  const host = cur.host.name,
    send = (x: Told) => () => did(sendTold(call, host, i, x))
  const did = (x: Promise<unknown>) => run(x.then(laneBump))
  const advised = foremanOf(i)
  // the foreman's advice or its answer comes while the choice is open: it is built again while its wait is the same
  const open = (p: Extract<Pop, { k: 'choose' }>) =>
    show({
      ...p,
      ...(foremanKind(n) && {
        relist: async (ls: { h: string; r: Result<'factory.list'> }[]) => {
          const r = ls.find((l) => l.h === host)?.r,
            item = r?.items.find((y) => y.project === i.project && y.key === i.key),
            need = item && needOf(item)
          let next: Pop = p
          if (item && need?.id === n.id) {
            laneAnswer(
              { cur, lane: { ...lane, item, pin: { ...lane.pin, need } }, mainW, now },
              { setPop, call, run, focusOn, laneBump, show: (y) => (next = y) },
            )
          }
          return next
        },
      }),
    })
  const type = (n: WaitOf<'question'>) =>
    setPop({
      k: 'rename',
      text: cut(
        `${i.key}: ${n.text.replace(/\s+/g, ' ')}${n.options ? ` ${n.options.map((o, k) => `${k + 1}. ${o.label}`).join(' · ')}` : ''}`,
        mainW - 8,
      ),
      q: draftOf(i),
      ...(advised && { note: cut(adviceLine(advised), 190) }),
      save: (text) =>
        text.trim()
          ? doAct(call, host, i, { do: 'answer', text: askAnswer(text, n.options) }).then(laneBump)
          : Promise.reject(new Error(t('factory.answerField'))),
    })
  if (n.kind === 'question') {
    type(n)
  } else if (n.kind === 'hold') {
    const acts = advisedFirst(i),
      f = foremanOf(i)
    open({
      k: 'choose',
      at: now,
      text: `${i.key}: ${needText(n)}`,
      // the failed criteria and their evidence; the foreman's advice quotes what it rests on
      ...(f?.reason || f?.talk.length
        ? { card: headOf(f), note: f.does ?? '', doc: foremanDoc(f) }
        : failedReview(i) && { verdict: i.verdict }),
      hint: [answerKeys(f), resolveKeys(i, acts), askKey(i)].filter(Boolean).join(' · '),
      opts: {
        ...answerOpts(i.key, f, send, setPop),
        ...resolveOpts(i, acts, { host, setPop, call, did, after: laneBump }),
        // asked: this choice shows the state from before
        ...(askKey(i) && { w: () => askOpt(i, { host, setPop, call, after: () => (setPop(closeBoth), laneBump()) }) }),
      },
    })
  } else if (n.kind === 'dispute') {
    const stop = actsOf(i, now).includes('stop'),
      f = foremanOf(i)
    open({
      k: 'choose',
      at: now,
      // the evidence may be long: what is advised stands over it
      text: [`${i.key}: ${needText(n)}`, f?.head].filter(Boolean).join('\n'),
      dispute: n, // /factory's block, its evidence too
      ...((f?.reason || f?.talk.length) && { card: headOf(f), note: f.does ?? '', doc: foremanDoc(f) }),
      hint: `↑↓ ${t('factory.scroll')}${answerKeys(f) && ` · ${answerKeys(f)}`} · k ${t('factory.keep')} · d ${t('factory.dropCriterion')}${stop ? ` · s ${t('factory.stop')}` : ''}${f?.asks ? ` · ${askKey(i)}` : ''}`,
      opts: {
        ...answerOpts(i.key, f, send, setPop),
        k: send({ do: 'keep' }),
        d: send({ do: 'dropCriterion' }),
        ...(f?.asks && { w: () => askOpt(i, { host, setPop, call, after: () => (setPop(closeBoth), laneBump()) }) }),
        ...(stop && {
          s: () => sure(setPop, t('factory.stopAsk', { key: i.key }), send({ do: 'stop' })),
        }),
      },
    })
  } else if (hasActs(n)) {
    const acts = needActs(i, n),
      f = foremanOf(i),
      why = whyLine(n.kind === 'merge' ? n.why : n.kind === 'go' ? i.why : null)
    open({
      k: 'choose',
      at: now,
      text: `${i.key}: ${[needText(n), why].filter(Boolean).join(' · ')}`,
      card: titleOf(i),
      ...((f?.reason || f?.talk.length) && { card: headOf(f), note: f.does ?? '', doc: foremanDoc(f) }),
      hint: [answerKeys(f), keyWords(acts), askKey(i)].filter(Boolean).join(' · '),
      opts: {
        ...answerOpts(i.key, f, send, setPop),
        ...needOpts(i, acts, { host, setPop, call, did, after: laneBump }),
        ...(askKey(i) && { w: () => askOpt(i, { host, setPop, call, after: () => (setPop(closeBoth), laneBump()) }) }),
      },
    })
  } else
    open({
      k: 'choose',
      at: now,
      text: `${i.key}: ${needText(n)}`,
      card: titleOf(i),
      doc: i.result ?? '',
      hint: `↑↓ ${t('factory.scroll')} · ${keyWords(stepKeys(n))}`,
      opts: Object.fromEntries(stepKeys(n).map(([k, , outcome]) => [k, send({ do: 'choose', outcome })])),
    })
  return true
}

type OptCx = {
  host: string
  setPop: SetPop
  call: Client['call']
  did: (p: Promise<unknown>) => unknown
  after: () => unknown
}
// The acts of needActs on their keys: a kill asks first, a clarify asks for its note.
export const needOpts = (i: FactoryItem, acts: NeedAct[], { host, setPop, call, did, after }: OptCx) =>
  Object.fromEntries(
    acts.map(([k, , a]) => {
      const go = () => did(doAct(call, host, i, a))
      return [
        k,
        a.do === 'kill'
          ? () => sure(setPop, t('factory.killAsk', { key: i.key }), go)
          : a.do === 'clarify'
            ? () =>
                setPop({
                  k: 'rename',
                  text: `${i.key}: ${t('factory.clarifyNote')}`,
                  q: draftOf(i),
                  save: (note) => doAct(call, host, i, { do: 'clarify', note: note.trim() }).then(after),
                })
            : go,
      ]
    }),
  )
// The human's word to the foreman, typed in a line: w, beside the acts. none: it takes no word now.
export const askKey = (i: FactoryItem) => (foremanOf(i)?.asks ? `w ${t('foreman.ask')}` : '')
export const askOpt = (
  i: FactoryItem,
  { host, setPop, call, after }: Pick<OptCx, 'host' | 'setPop' | 'call' | 'after'>,
) =>
  setPop({
    k: 'rename',
    text: `${i.key}: ${t('foreman.ask')}`,
    q: '',
    save: (text) => (text.trim() ? askForeman(call, host, i, text).then(after) : Promise.resolve()),
  })
// A criterion's new words in a line that has the old ones: the one that the foreman would change with its draft, else
// the only one, else picked by its number first.
function amendOpt(i: FactoryItem, { host, setPop, call, after }: Pick<OptCx, 'host' | 'setPop' | 'call' | 'after'>) {
  const xs = waitOf(i, 'hold')?.criteria ?? [],
    draft = foremanOf(i)?.amend
  // picked: the pick closes too, it shows the old words
  const write = (from: string, id: string, { q = from, picked = false } = {}) =>
    setPop({
      k: 'rename',
      text: `${i.key}: ${t('factory.amendTo', { id })}`,
      q,
      save: (to) =>
        to.trim() && to.trim() !== from
          ? doAct(call, host, i, { do: 'amend', criterion: id, to: to.trim() }).then(() => {
              if (picked) setPop(closeBoth)
              return after()
            })
          : Promise.reject(new Error(t('factory.amendSame'))),
    })
  if (draft) return write(draft.from, draft.id, { q: draft.to })
  if (xs.length === 1) return write(xs[0]!.text, xs[0]!.id)
  setPop({
    k: 'choose',
    at: Date.now(),
    text: `${i.key}: ${t('factory.amend')}`,
    note: t('factory.amendTip'),
    doc: xs.map((x, n) => `${n + 1}. ${x.text}`).join('\n'),
    hint: xs.map((x, n) => `${n + 1} ${x.id}`).join(' · '),
    opts: Object.fromEntries(xs.map((x, n) => [String(n + 1), () => write(x.text, x.id, { picked: true })])),
  })
}
// The foreman's draft as a one-line field holds it.
export const draftOf = (i: FactoryItem) => foremanOf(i)?.note?.replace(/\s+/g, ' ') ?? ''
// The foreman's question as its card's head, and its answers on 1 and 2. A builder's question has none: a number there
// is one of the builder's own options, and a types the answer, the foreman's draft in it.
export const headOf = (f: Foreman) => f.plain?.question ?? f.head
const answersOf = (f: Foreman | null) =>
  f?.builder ? [] : (f?.plain?.answers ?? []).map((a, n): [string, string, Told] => [String(n + 1), a.label, a.send])
const answerKeys = (f: Foreman | null) => keyWordsOf(answersOf(f))
const keyWordsOf = (xs: [string, string, Told][]) => xs.map(([k, label]) => `${k} ${label}`).join(' · ')
// A drop asks first, as its own key does.
export const answerOpts = (key: string, f: Foreman | null, send: (x: Told) => () => unknown, setPop: SetPop) =>
  Object.fromEntries(
    answersOf(f).map(([k, , x]) => {
      const d = x.do === 'drop' && dropAsk(key, send(x))
      return [k, d ? () => sure(setPop, d.text, d.act) : send(x)]
    }),
  )
export const viewsDoc = (v: Views) =>
  [v.head, ...v.rows.map((x) => `  ${[x.who, x.pick].filter(Boolean).join(' · ')}: ${x.text}`)]
    .filter(Boolean)
    .join('\n')
// The foreman's advice whole, what it rests on quoted.
export const foremanDoc = (f: Foreman) =>
  [
    f.guard,
    ...(f.plain?.answers ?? []).map((a, n) =>
      [
        `${f.builder ? '–' : n + 1} ${a.label}${a.best ? ` · ${t('factory.feed.best')}` : ''}`,
        a.was && t('factory.amendWas', { text: a.was }),
        a.words && `«${a.words}»`,
        a.does,
      ]
        .filter(Boolean)
        .join('\n'),
    ),
    [f.reason, f.keeps && t('foreman.keeps')].filter(Boolean).join(' '),
    f.missing,
    f.views?.open && viewsDoc(f.views),
    f.keeps?.reminds && t('foreman.reminds'),
    ...f.talk.map((x) => `${x.who}:\n${x.text}`),
    f.note
      && `${t(f.pick === 'clarify' ? 'foreman.draftClarify' : f.pick === 'split' ? 'foreman.draftSplit' : f.pick ? 'foreman.draftAnswer' : 'foreman.draft')}:\n${f.note}`,
    f.amend
      && `${t('factory.amendTo', { id: f.amend.id })}:\n${f.amend.to}\n${t('factory.amendWas', { text: f.amend.from })}`,
    ...f.quotes.map((q) => `${q.who}:\n${q.text.replace(/^/gm, '> ')}`),
    f.views && !f.views.open && viewsDoc(f.views),
    f.views?.cost,
    f.cost,
  ]
    .filter(Boolean)
    .join('\n\n')
// A waiting item's answers (resolveActs) on their keys (RESOLVE_KEYS): did runs each call; rework asks for its note
// first, then after.
export function resolveOpts(
  i: FactoryItem,
  acts: ResolveAct[],
  { host, setPop, call, did, after }: OptCx,
): Record<string, () => unknown> {
  const to = (a: Exclude<PlainAct, 'rework'>) => () => did(doAct(call, host, i, { do: a }))
  const go: Record<ResolveAct, () => unknown> = {
    rework: () =>
      setPop({
        k: 'rename',
        text: `${i.key}: ${t('factory.reworkNote')}`,
        q: draftOf(i),
        save: (note) => doAct(call, host, i, { do: 'rework', ...(note.trim() && { note: note.trim() }) }).then(after),
      }),
    rerun: to('rerun'),
    skip: to('skip'),
    swap: to('swap'),
    already: to('already'),
    reviewAgain: to('reviewAgain'),
    amend: () => amendOpt(i, { host, setPop, call, after }),
    requeue: to('requeue'),
    toPr: () => (notify(`${i.key}: ${t('lane.need.push')}`), to('toPr')()),
    drop: () => {
      const d = dropAsk(i.key, to('drop'))
      sure(setPop, d.text, d.act)
    },
  }
  return {
    ...Object.fromEntries(acts.map((a) => [RESOLVE_KEYS[a], go[a]])),
    ...(askKey(i) && { w: () => askOpt(i, { host, setPop, call, after }) }),
  }
}

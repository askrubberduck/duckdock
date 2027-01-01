import { askForeman, doAct, sendTold } from '../../client/factory/act.ts'
import { adviceLine, mainFirst, foremanOf, type Foreman, type Told } from '../../client/factory/foreman.ts'
import {
  dropAsk,
  failedReview,
  needText,
  titleOf,
  opensPr,
  type ResolveAct,
  whyLine,
} from '../../client/factory/lane.ts'
import { notify } from '../../client/notices.ts'
import { type LaneData } from '../../client/tickets/lane.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type FactoryItem, needOf, type Result, type WaitOf } from '../../protocol.ts'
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
      ...('advice' in n && {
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
    const acts = mainFirst(i)
    open({
      k: 'choose',
      at: now,
      text: `${i.key}: ${needText(n)}`,
      ...(failedReview(i) && { verdict: i.verdict }), // the failed criteria and their evidence
      hint: resolveKeys(i, acts),
      opts: resolveOpts(i, acts, { host, setPop, call, did, after: laneBump }),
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
        ...answerOpts(f, send),
        ...needOpts(i, acts, { host, setPop, call, did, after: laneBump }),
        // asked: this choice shows the state from before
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
// The acts of needActs on their keys: a kill or a drop asks first.
export const needOpts = (i: FactoryItem, acts: NeedAct[], { host, setPop, call, did }: OptCx) =>
  Object.fromEntries(
    acts.map(([k, , a]) => {
      const go = () => did(doAct(call, host, i, a))
      return [
        k,
        a.do === 'kill' || a.do === 'drop'
          ? () => sure(setPop, t(a.do === 'kill' ? 'factory.killAsk' : 'factory.dropAsk', { key: i.key }), go)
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
// The foreman's draft as a one-line field holds it.
export const draftOf = (i: FactoryItem) => foremanOf(i)?.note?.replace(/\s+/g, ' ') ?? ''
// The foreman's question as its card's head, and its answers on 1 and 2. A builder's question has none: a number there
// is one of the builder's own options, and a types the answer, the foreman's draft in it.
export const headOf = (f: Foreman) => f.plain?.question ?? f.head
const answersOf = (f: Foreman | null) =>
  f?.builder ? [] : (f?.plain?.answers ?? []).map((a, n): [string, string, Told] => [String(n + 1), a.label, a.send])
const answerKeys = (f: Foreman | null) => keyWordsOf(answersOf(f))
const keyWordsOf = (xs: [string, string, Told][]) => xs.map(([k, label]) => `${k} ${label}`).join(' · ')
export const answerOpts = (f: Foreman | null, send: (x: Told) => () => unknown) =>
  Object.fromEntries(answersOf(f).map(([k, , x]) => [k, send(x)]))
// The foreman's advice whole, what it rests on quoted.
export const foremanDoc = (f: Foreman) =>
  [
    ...(f.plain?.answers ?? []).map((a, n) =>
      [
        `${f.builder ? '–' : n + 1} ${a.label}${a.best ? ` · ${t('factory.feed.best')}` : ''}`,
        a.words && `«${a.words}»`,
        a.does,
      ]
        .filter(Boolean)
        .join('\n'),
    ),
    [f.reason, f.keeps && t('foreman.keeps')].filter(Boolean).join(' '),
    f.keeps?.reminds && t('foreman.reminds'),
    ...f.talk.map((x) => `${x.who}:\n${x.text}`),
    f.note && `${t('foreman.draftAnswer')}:\n${f.note}`,
    ...f.quotes.map((q) => `${q.who}:\n${q.text.replace(/^/gm, '> ')}`),
    f.cost,
  ]
    .filter(Boolean)
    .join('\n\n')
// A waiting item's answers (resolveActs) on their keys (RESOLVE_KEYS): did runs each call.
export function resolveOpts(
  i: FactoryItem,
  acts: ResolveAct[],
  { host, setPop, call, did }: OptCx,
): Record<string, () => unknown> {
  const to = (a: ResolveAct) => () => did(doAct(call, host, i, { do: a }))
  const go: Record<ResolveAct, () => unknown> = {
    requeue: to('requeue'),
    accept: () => {
      if (opensPr(i)) notify(`${i.key}: ${t('lane.need.push')}`)
      return to('accept')()
    },
    drop: () => {
      const d = dropAsk(i.key, to('drop'))
      sure(setPop, d.text, d.act)
    },
  }
  return Object.fromEntries(acts.map((a) => [RESOLVE_KEYS[a], go[a]]))
}

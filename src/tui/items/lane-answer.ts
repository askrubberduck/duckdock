import {
  dropAsk,
  failedReview,
  RESOLVE_TO,
  resolveActs,
  stoppable,
  titleOf,
  type ResolveAct,
} from '../../client/lane.ts'
import { notify } from '../../client/notices.ts'
import { needText, type LaneData } from '../../client/ticket-lane.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { FactoryItem } from '../../protocol.ts'
import { askAnswer } from '../cards.tsx'
import { cut } from '../keys.ts'
import { RESOLVE_KEYS, resolveKeys } from '../lane.ts'
import { sure, type Cur, type Run, type SetPop } from './pop.ts'

// ^a: the chat's needs-you answer (client/lane.ts needOf), as /factory gives it; the builder's own question is the
// composer's already. false: nothing to answer (^a stays the composer's line start).
export function laneAnswer(
  { cur, lane, mainW, now }: { cur: Cur | undefined; lane: LaneData | null | undefined; mainW: number; now: number },
  {
    setPop,
    call,
    run,
    focusOn,
    laneBump,
  }: { setPop: SetPop; call: Client['call']; run: Run; focusOn: (f: 'composer') => void; laneBump: () => unknown },
) {
  const i = lane?.item,
    n = lane?.pin.need
  if (!cur || !i || !n || n.k === 'watch' || n.k === 'busy') return false
  if (n.k === 'ask') return (focusOn('composer'), true)
  const host = cur.host.name,
    base = { project: i.project, key: i.key }
  const did = (x: Promise<unknown>) => run(x.then(laneBump))
  if (n.k === 'answer')
    setPop({
      k: 'rename',
      text: cut(
        `${i.key}: ${n.question.replace(/\s+/g, ' ')}${n.options ? ` ${n.options.map((o, k) => `${k + 1}. ${o.label}`).join(' · ')}` : ''}`,
        mainW - 8,
      ),
      q: '',
      save: (text) =>
        text.trim()
          ? call(host, 'factory.answer', { ...base, text: askAnswer(text, n.options) }).then(laneBump)
          : Promise.reject(new Error(t('factory.answerField'))),
    })
  else if (n.k === 'resolve') {
    const acts = resolveActs(i)
    setPop({
      k: 'choose',
      at: now,
      text: `${i.key}: ${needText(n)}`,
      ...(failedReview(i) && { verdict: i.verdict }), // the failed criteria and their evidence
      hint: resolveKeys(i, acts),
      opts: resolveOpts(i, acts, { host, setPop, call, did, after: laneBump }),
    })
  } else if (n.k === 'dispute') {
    const stop = stoppable(i)
    setPop({
      k: 'choose',
      at: now,
      text: `${i.key}: ${needText(n)}`,
      ...(i.dispute && { dispute: i.dispute }), // /factory's block, its evidence too
      hint: `↑↓ ${t('factory.scroll')} · k ${t('factory.keep')} · d ${t('factory.dropCriterion')}${stop ? ` · s ${t('factory.stop')}` : ''}`,
      opts: {
        k: () => did(call(host, 'factory.dispute', { ...base, verdict: 'keep' })),
        d: () => did(call(host, 'factory.dispute', { ...base, verdict: 'drop' })),
        ...(stop && {
          s: () => sure(setPop, t('factory.stopAsk', { key: i.key }), () => did(call(host, 'factory.stop', base))),
        }),
      },
    })
  } else
    setPop({
      k: 'choose',
      at: now,
      text: `${i.key}: ${needText(n)}`,
      card: titleOf(i),
      doc: i.result ?? '',
      hint: `↑↓ ${t('factory.scroll')} · ${n.k === 'seen' ? `s ${t('factory.seen')}` : `a ${t('factory.accept')} · r ${t('factory.reject')}`}`,
      opts:
        n.k === 'seen'
          ? { s: () => did(call(host, 'factory.accept', { ...base, verdict: 'seen' })) }
          : {
              a: () => did(call(host, 'factory.accept', { ...base, verdict: 'accept' })),
              r: () => did(call(host, 'factory.accept', { ...base, verdict: 'reject' })),
            },
    })
  return true
}

// A waiting item's answers (resolveActs) on their keys (RESOLVE_KEYS): did runs each call; rework asks for its note
// first, then after.
export function resolveOpts(
  i: FactoryItem,
  acts: ResolveAct[],
  {
    host,
    setPop,
    call,
    did,
    after,
  }: {
    host: string
    setPop: SetPop
    call: Client['call']
    did: (p: Promise<unknown>) => unknown
    after: () => unknown
  },
) {
  const base = { project: i.project, key: i.key }
  const to = (a: Exclude<ResolveAct, 'rework'>) => () =>
    did(call(host, 'factory.resolve', { ...base, to: RESOLVE_TO[a] }))
  const go: Record<ResolveAct, () => unknown> = {
    rework: () =>
      setPop({
        k: 'rename',
        text: `${i.key}: ${t('factory.reworkNote')}`,
        q: '',
        save: (note) =>
          call(host, 'factory.resolve', { ...base, to: 'rework', ...(note.trim() && { note: note.trim() }) }).then(
            after,
          ),
      }),
    already: to('already'),
    reviewAgain: to('reviewAgain'),
    requeue: to('requeue'),
    toPr: () => (notify(`${i.key}: ${t('lane.need.busy')}`), to('toPr')()),
    drop: () => {
      const d = dropAsk(i.key, to('drop'))
      sure(setPop, d.text, d.act)
    },
  }
  return Object.fromEntries(acts.map((a) => [RESOLVE_KEYS[a], go[a]]))
}

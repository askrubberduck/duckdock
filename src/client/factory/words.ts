// A stopped item in words, and what the human's answer to it sends: for the app, the TUI and the messenger's cards
// (hostd/bots/cards.ts). No store and no call.
import { t } from '../../i18n/index.ts'
import {
  type ActId,
  ACTS,
  actsOf,
  adviceFor,
  builderOf,
  type FactoryAct,
  type FactoryItem,
  type FactoryWhy,
  isReviewFail,
  needOf,
  type Params,
  placeOf,
  waitIdOf,
  waitOf,
  HUMAN_BY,
} from '../../protocol.ts'
import { dayText } from '../time.ts'

// Its title: the prompt's first line (draftOf's "KEY: title"), its key off.
export const titleOf = (i: FactoryItem) => {
  const l = i.prompt.split('\n', 1)[0]!.trim()
  return l.startsWith(`${i.key}: `) ? l.slice(i.key.length + 2) : l
}
// A held item its failed review parked: its Rework sends what failed, its To PR goes over the reviewer.
export const failedReview = (i: FactoryItem) =>
  placeOf(i) === 'hold' && isReviewFail(i.why) && !!builderOf(i)?.session && !!i.verdict && !i.verdict.pass
// A why (FactoryItem.why, a wait's) as the screens say it: its code's phrase with its args, those hostd
// words by a fixed set in the language too (by the human, how done or canceled).
export const whyLine = (w: FactoryWhy | null | undefined) =>
  w
    ? t(`factory.why.${w.code}`, {
        ...w.args,
        ...(w.args.by === HUMAN_BY && { by: t('factory.why.who.human') }),
        ...(w.args.by === 'foreman' && { by: t('foreman.name') }),
        ...(typeof w.args.till === 'number' && { till: dayText(w.args.till) }),
        ...((w.args.how === 'done' || w.args.how === 'canceled') && { how: t(`factory.why.how.${w.args.how}`) }),
      })
    : ''
// A held item's answers.
export type ResolveAct = Extract<
  ActId,
  'rerun' | 'skip' | 'rework' | 'swap' | 'already' | 'reviewAgain' | 'amend' | 'requeue' | 'toPr' | 'drop'
>
const isResolve = (a: ActId): a is ResolveAct => ACTS[a].on === 'hold'
export const resolveActs = (i: FactoryItem) => (waitOf(i, 'hold') ? actsOf(i, Date.now()).filter(isResolve) : [])
export const resolveLabel = (i: FactoryItem, a: ResolveAct) =>
  t(a === 'already' ? 'factory.doneAlready' : a === 'toPr' && failedReview(i) ? 'factory.toPrAnyway' : `factory.${a}`)
// A call's params on what the screen drew: its wait's id says what the human saw.
export const actParams = (i: FactoryItem, act: FactoryAct): Params<'factory.act'> => {
  const wait = waitIdOf(i, act.do),
    advice = adviceFor(i, act.do)
  return {
    ...{ project: i.project, key: i.key },
    ...(wait !== undefined && { wait }),
    ...(advice !== undefined && { advice }),
    act,
  }
}
export const askParams = (i: FactoryItem, text: string, pick?: number): Params<'factory.foreman_ask'> => {
  const n = needOf(i)
  return {
    ...{ project: i.project, key: i.key, wait: n?.id ?? '' },
    advice: (n && 'advice' in n && n.advice?.id) || 0,
    text: text.trim(),
    ...(pick !== undefined && { pick }),
  }
}

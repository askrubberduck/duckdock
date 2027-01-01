// A stopped item in words, and what the human's answer to it sends: for the app, the TUI and the messenger's cards
// (hostd/bots/cards.ts). No store and no call.
import { t } from '../../i18n/index.ts'
import {
  FACTORY_WHY,
  whyText,
  type ActId,
  ACTS,
  actsOf,
  adviceFor,
  type FactoryAct,
  type FactoryItem,
  type FactoryWhy,
  isReviewFail,
  needOf,
  type Params,
  placeOf,
  standsFast,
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
// A held item that its failed review parked: its accept goes over the reviewer.
export const failedReview = (i: FactoryItem) =>
  placeOf(i) === 'hold' && isReviewFail(i.why) && !!i.verdict && !i.verdict.pass
// A why (FactoryItem.why, a wait's) as the screens say it: its code's phrase with its args, those hostd
// words by a fixed set in the language too (by the human, how done or canceled).
export const whyLine = (w: FactoryWhy | null | undefined) =>
  w && !Object.hasOwn(FACTORY_WHY, w.code)
    ? whyText(w) // a stored code that this build no longer has
    : w
      ? t(`factory.why.${w.code}`, {
          ...w.args,
          ...(typeof w.args.till === 'number' && { till: dayText(w.args.till) }),
          ...(w.args.by === HUMAN_BY && { by: t('factory.why.who.human') }),
          ...(w.args.by === 'foreman' && { by: t('foreman.name') }),
          ...((w.args.how === 'done' || w.args.how === 'canceled') && { how: t(`factory.why.how.${w.args.how}`) }),
        })
      : ''
// A held item's answers.
export type ResolveAct = Extract<ActId, 'accept' | 'requeue' | 'drop'>
const isResolve = (a: ActId): a is ResolveAct => ACTS[a].on === 'hold'
export const resolveActs = (i: FactoryItem) => (waitOf(i, 'hold') ? actsOf(i, Date.now()).filter(isResolve) : [])
// Whether the human's accept opens its PR: not past a project's step, nor for a task that was done already.
export const opensPr = (i: FactoryItem) => !standsFast(placeOf(i)) && i.why?.code !== 'already'
// A button's words, by what stopped the item: a project's step past its PR, a task that was done already, its work.
export const resolveLabel = (i: FactoryItem, a: ResolveAct) => {
  const step = standsFast(placeOf(i))
  return t(
    a !== 'accept'
      ? a === 'requeue' && step
        ? 'factory.rerun'
        : `factory.${a}`
      : step
        ? 'factory.skip'
        : !opensPr(i)
          ? 'factory.doneAlready'
          : failedReview(i)
            ? 'factory.toPrAnyway'
            : 'factory.toPr',
  )
}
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

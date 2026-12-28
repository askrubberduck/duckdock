// The foreman's advice on what an item waits for the human for (protocol/factory-foreman.ts), as every screen says it. Its text and its quotes
// are untrusted: plain text.
import { t } from '../i18n/index.ts'
import {
  actsOf,
  isReviewFail,
  needOf,
  waitOf,
  type Advice,
  type AdvisedAct,
  type FactoryAct,
  type FactoryItem,
  type Quote,
} from '../protocol.ts'
import { orStale } from './factory-act.ts'
import { resolveActs, resolveLabel, trimDollars, whyLine, type ResolveAct } from './lane.ts'
import type { Client } from './types.ts'

// head: its line; reason, missing: the model's words. act: the main button's, does: what pressing it does, hostd's own
// words. rest: the other acts. talk: the human's last word to it and its answer; asks: it may be asked now.
export interface Foreman {
  id: number // the advice's: what the human began on it (a note, another act) goes with it
  head: string
  tone: '' | 'muted'
  guard?: string // the protected files that the human lets through, or that hostd could not list, in its own words: never folded
  reason?: string
  missing?: string
  cost?: string // what the advice cost
  act?: AdvisedAct & ResolveAct // a park's: its card has the button
  pick?: AdvisedAct // another wait's: that wait's own form has the button
  does?: string
  note?: string
  amend?: Advice['amend'] // the criterion's new words, a draft
  quotes: { who: string; by: string; text: string }[] // by: who alone, with no round nor criterion
  rest: ResolveAct[]
  talk: { who: string; text: string }[]
  asks: boolean
  plain?: Plain
}
// The matter as one question in plain words, and what the human may press: the advised answer first. None: the
// foreman reads or answers, nothing to press yet.
export interface Plain {
  question: string
  answers: PlainAnswer[]
}
// does: what pressing it does, hostd's own words; words: what goes to an agent, or into the criterion, in the human's
// name; send: the act whole.
export interface PlainAnswer {
  label: string
  best: boolean
  does: string
  words?: string
  was?: string // the criterion's old words, which words replace
  send: FactoryAct
}
// An advised act whole, with the foreman's words in it; null: it needs words that the foreman left out.
const wholeOf = (a: AdvisedAct, note: string | undefined, amend: Advice['amend']): FactoryAct | null => {
  switch (a) {
    case 'rework':
    case 'swap':
      return { do: a, ...(note && { note }) }
    case 'answer':
      return note ? { do: a, text: note } : null
    case 'clarify':
    case 'split':
      return note ? { do: a, note } : null
    case 'amend':
      return amend ? { do: a, criterion: amend.id, to: amend.to } : null
    default:
      return { do: a }
  }
}
// The words that an act carries: shown as sent, never the advice's own.
const wordsOf = (x: FactoryAct) =>
  x.do === 'amend' ? x.to : x.do === 'answer' ? x.text : 'note' in x ? x.note : undefined
function plainOf(i: FactoryItem, a: Advice): Plain | undefined {
  const { say } = a
  if (!say) return undefined
  const open = actsOf(i, Date.now()),
    answer = (act: AdvisedAct, label: string | undefined, note: string | undefined, best: boolean): PlainAnswer[] => {
      const send = open.includes(act) ? wholeOf(act, note, a.amend) : null,
        words = send && wordsOf(send)
      return send
        ? [
            {
              label: label ?? actLabel(i, act),
              best,
              does: doesOf(i, act),
              ...(words && { words }),
              ...(send.do === 'amend' && a.amend && { was: a.amend.from }),
              send,
            },
          ]
        : []
    },
    answers = [
      ...(a.act ? answer(a.act, say.label, a.note, true) : []),
      ...(say.other ? answer(say.other.act, say.other.label, say.other.note, false) : []),
    ]
  return { question: say.question, answers }
}
// The acts of a parked item with the advised one first: a screen without a main button offers them so.
export const advisedFirst = (i: FactoryItem) => {
  const f = foremanOf(i)
  return f?.act ? [f.act, ...f.rest] : resolveActs(i)
}
const quoteWho = (q: Quote) =>
  [t(`foreman.from.${q.from}`), q.round && t('foreman.round', { n: q.round }), q.id].filter(Boolean).join(' · ')
const quoteText = ({ text, signal: s }: Quote) => {
  if (!s) return text
  const tasks = [...s.tasks.map((x) => `«${x}»`), ...(s.more ? [t('foreman.line.more', { n: s.more })] : [])].join(', ')
  return [
    s.code === 'heldBy' && t('foreman.line.heldBy', { of: s.of ?? '' }),
    tasks && t(s.code === 'heldBy' ? 'foreman.line.same' : 'foreman.line.holds', { tasks }),
  ]
    .filter(Boolean)
    .join(' ')
}
const actLabel = (i: FactoryItem, a: AdvisedAct) => {
  const own = resolveActs(i).find((x) => x === a)
  return own ? resolveLabel(i, own) : t(`factory.${a as Exclude<AdvisedAct, 'toPr'>}`)
}
// What pressing an act does.
export const doesOf = (i: FactoryItem, a: AdvisedAct) => {
  const why = waitOf(i, 'hold')?.why
  return a === 'toPr' && !isReviewFail(why)
    ? t(why?.code === 'protected' ? 'foreman.does.toPrPaths' : 'foreman.does.toPrStop')
    : a === 'defer' && i.why?.code === 'owner'
      ? t('foreman.does.deferOwner')
      : i.doc && (a === 'amend' || a === 'rework' || a === 'reviewAgain')
        ? t(`foreman.does.${a}Doc`, { usd: trimDollars(i.limits.maxUsd) })
        : t(`foreman.does.${a}`, { usd: trimDollars(i.limits.maxUsd) })
}
export function foremanOf(i: FactoryItem): Foreman | null {
  const n = needOf(i)
  if (!n || !('advice' in n) || !n.advice) return null
  const a = n.advice,
    acts = n.kind === 'hold' ? resolveActs(i) : []
  const talk = [
    ...(a.ask ? [{ who: t('foreman.from.human'), text: a.ask }] : []),
    ...(a.answer ? [{ who: t('foreman.name'), text: a.answer }] : []),
    ...(a.state === 'ready' && a.why
      ? [{ who: t('foreman.name'), text: t(a.why === 'limit' ? 'foreman.noAnswer.limit' : 'foreman.noAnswer.failed') }]
      : []),
  ]
  if (a.state !== 'ready') {
    const head = t(
      a.state === 'asked'
        ? a.ask
          ? 'foreman.answers'
          : 'foreman.asked'
        : a.why === 'limit'
          ? 'foreman.limit'
          : 'foreman.failed',
    )
    return {
      head,
      id: a.id,
      tone: 'muted',
      quotes: [],
      rest: acts,
      talk,
      asks: a.state !== 'asked',
      // a park says nothing by itself; another wait has its own question to show meanwhile
      ...(a.state === 'asked' && n.kind === 'hold' && { plain: { question: head, answers: [] } }),
    }
  }
  const act = acts.find((x): x is AdvisedAct & ResolveAct => x === a.act),
    pick = n.kind !== 'hold' && a.act && actsOf(i, Date.now()).includes(a.act) ? a.act : undefined,
    does = act ?? pick,
    plain = plainOf(i, a)
  return {
    id: a.id,
    head: act
      ? t('foreman.advises', { act: resolveLabel(i, act) })
      : pick
        ? t('foreman.advises', { act: t(`factory.${pick}`) })
        : t('foreman.unsure'),
    tone: '',
    reason: a.reason,
    ...(a.missing && { missing: a.missing }),
    ...(a.usd && { cost: t('foreman.cost', { usd: `$${a.usd.toFixed(2)}` }) }),
    ...(act && { act }),
    ...(pick && { pick }),
    ...(does && { does: doesOf(i, does) }),
    ...(a.note && { note: a.note }),
    ...(act === 'amend' && { amend: a.amend }),
    quotes: a.quotes.map((q) => ({ who: quoteWho(q), by: t(`foreman.from.${q.from}`), text: quoteText(q) })),
    rest: acts.filter((x) => x !== act),
    talk,
    asks: true,
    ...(plain && { plain }),
    ...(n.kind === 'hold' && (n.why?.code === 'protected' || n.why?.code === 'unlisted') && { guard: whyLine(n.why) }),
  }
}
// The advice in a line, for a folded entry.
export const adviceLine = (f: Foreman) =>
  (f.plain ? [f.plain.question, f.plain.answers.find((x) => x.best)?.label] : [`${f.head}.`, f.reason])
    .filter(Boolean)
    .join(' ')
// The human's word to the foreman, on the stop that the item was drawn with.
export const askForeman = (call: Client['call'], host: string, i: FactoryItem, text: string) =>
  orStale(
    call,
    host,
    i,
    call(host, 'factory.foreman_ask', {
      project: i.project,
      key: i.key,
      wait: needOf(i)?.id ?? '',
      text: text.trim(),
    }),
  )

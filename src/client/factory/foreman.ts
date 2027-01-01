// The foreman's advice on what an item waits for the human for (protocol/factory/foreman.ts), as every screen says it. Its text and its quotes
// are untrusted: plain text.
import { t } from '../../i18n/index.ts'
import {
  askedBy,
  REMIND_MS,
  needOf,
  type Advice,
  type FactoryAct,
  type FactoryItem,
  type FactoryWhyCode,
  type Quote,
} from '../../protocol.ts'
import { trimDollars } from '../look.ts'
import { resolveActs, type ResolveAct } from './words.ts'

// head: its line; reason: the model's words. does: what the advised act does, in hostd's own words. talk: the human's last
// word to it and its answer; asks: it may be asked now.
export interface Foreman {
  id: number // the advice's: what the human began on it (a note, another act) goes with it
  head: string
  tone: '' | 'muted'
  reason?: string
  cost?: string // what the advice cost
  does?: string
  note?: string
  quotes: { who: string; by: string; text: string }[] // by: who alone, with no round nor criterion
  talk: { who: string; text: string }[]
  asks: boolean
  builder?: true // a builder's question: its own options and the human's words go to the builder
  keeps?: { reminds: boolean } // it asks a question of its own: the answer is remembered; reminds: once more, tomorrow
  plain?: Plain
}
// The matter as one question in plain words, and what the human may press: the advised answer first. None: the
// foreman reads or answers, nothing to press yet.
export interface Plain {
  question: string
  answers: PlainAnswer[]
}
// does: what pressing it does, hostd's own words; words: what goes to an agent in the human's name; send: the act whole.
export interface PlainAnswer {
  label: string
  best: boolean
  does: string
  words?: string
  send: Told
}
// An answer to the foreman's own question: its place among those offered, and what goes ahead with it.
export type Told = FactoryAct | { do: 'tell'; pick: number; text: string; act?: 'go' }
export const starts = (x: Told) => x.do === 'go' || (x.do === 'tell' && x.act === 'go')
const doesOf = (i: FactoryItem, a: 'answer' | 'go' | 'tell') =>
  t(`foreman.does.${a}`, { usd: trimDollars(i.limits.maxUsd) })
function plainOf(i: FactoryItem, a: Advice, builder: boolean): Plain | undefined {
  const { say } = a
  if (!say) return undefined
  const draft = (label: string | undefined, text: string | undefined, best: boolean): PlainAnswer[] =>
    a.act && text
      ? [
          {
            label: label ?? t('factory.answer'),
            best,
            does: doesOf(i, 'answer'),
            words: text,
            send: { do: 'answer', text },
          },
        ]
      : []
  return {
    question: say.question,
    answers: [
      ...draft(say.label, a.note, true),
      ...draft(say.other?.label, say.other?.note, false),
      ...(askedBy(a)?.answers ?? []).map(({ label, act }, pick) => ({
        label,
        best: false,
        // the card says that an answer is remembered, but for a builder's question
        does: act ? doesOf(i, act) : builder ? t('foreman.keeps') : doesOf(i, 'tell'),
        ...(act && { words: `${say.question} ${label}` }),
        send: { do: 'tell' as const, pick, text: label, ...(act && { act }) },
      })),
    ],
  }
}
// A stopped item's main act, the same on each screen: to take the work where nothing failed it, else once more. None
// while another wait of it asks first (a question): the main button is that one's.
const READY: readonly (FactoryWhyCode | undefined)[] = ['already', 'protected', 'unlisted']
export const mainAct = (i: FactoryItem): ResolveAct | undefined => {
  const n = needOf(i)
  if (n?.kind !== 'hold') return undefined
  const main = READY.includes(n.why?.code) ? 'accept' : 'requeue'
  return resolveActs(i).includes(main) ? main : undefined
}
// Its acts with the main one first: a screen without a main button offers them so.
export const mainFirst = (i: FactoryItem) => {
  const main = mainAct(i)
  return main ? [main, ...resolveActs(i).filter((a) => a !== main)] : resolveActs(i)
}
const quoteBy = (q: Quote) => t(`foreman.from.${q.from}`)
const quoteWho = (q: Quote) =>
  [quoteBy(q), q.round && t('foreman.round', { n: q.round }), q.id].filter(Boolean).join(' · ')
export function foremanOf(i: FactoryItem): Foreman | null {
  const n = needOf(i)
  if (!n || !('advice' in n) || !n.advice) return null
  const a = n.advice
  const talk = [
    ...(a.ask ? [{ who: t('foreman.from.human'), text: a.ask }] : []),
    ...(a.answer ? [{ who: t('foreman.name'), text: a.answer }] : []),
    ...(a.state === 'ready' && a.why
      ? [{ who: t('foreman.name'), text: t(a.why === 'limit' ? 'foreman.noAnswer.limit' : 'foreman.noAnswer.failed') }]
      : []),
  ]
  if (a.state !== 'ready')
    return {
      head: t(
        a.state === 'asked'
          ? a.ask
            ? 'foreman.answers'
            : 'foreman.asked'
          : a.why === 'limit'
            ? 'foreman.limit'
            : 'foreman.failed',
      ),
      id: a.id,
      tone: 'muted',
      quotes: [],
      talk,
      asks: a.state !== 'asked',
    }
  const builder = n.kind === 'question',
    asked = askedBy(a),
    plain = plainOf(i, a, builder)
  return {
    id: a.id,
    head: a.act ? t('foreman.advises', { act: t('factory.answer') }) : (asked?.question ?? t('foreman.unsure')),
    tone: '',
    reason: a.reason,
    ...(a.usd && { cost: t('foreman.cost', { usd: `$${a.usd.toFixed(2)}` }) }),
    ...(a.act && { does: doesOf(i, a.act) }),
    ...(a.note && { note: a.note }),
    quotes: a.quotes.map((q) => ({ who: quoteWho(q), by: quoteBy(q), text: q.text })),
    talk,
    asks: true,
    ...(plain && { plain }),
    ...(builder && { builder }),
    ...(asked && !builder && { keeps: { reminds: Date.now() - (a.at ?? 0) < REMIND_MS } }),
  }
}
// The advice in a line, for a folded entry.
export const adviceLine = (f: Foreman) =>
  (f.plain ? [f.plain.question, f.plain.answers.find((x) => x.best)?.label] : [`${f.head}.`, f.reason])
    .filter(Boolean)
    .join(' ')

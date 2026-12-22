// The foreman's advice on a parked item (protocol/factory-foreman.ts), as every screen says it. Its text and its quotes
// are untrusted: plain text.
import { t } from '../i18n/index.ts'
import { waitOf, type Advice, type AdvisedAct, type FactoryItem, type Quote } from '../protocol.ts'
import { orStale } from './factory-act.ts'
import { resolveActs, resolveLabel, trimDollars, type ResolveAct } from './lane.ts'
import type { Client } from './types.ts'

// head: its line; reason, missing: the model's words. act: the main button's, does: what pressing it does, hostd's own
// words. rest: the other acts. talk: the human's last word to it and its answer; asks: it may be asked now.
export interface Foreman {
  id: number // the advice's: what the human began on it (a note, another act) goes with it
  head: string
  tone: '' | 'muted'
  reason?: string
  missing?: string
  act?: AdvisedAct
  does?: string
  note?: string
  amend?: Advice['amend'] // the criterion's new words, a draft
  quotes: { who: string; text: string }[]
  rest: ResolveAct[]
  talk: { who: string; text: string }[]
  asks: boolean
}
// The acts of a parked item with the advised one first: a screen without a main button offers them so.
export const advisedFirst = (i: FactoryItem) => {
  const f = foremanOf(i)
  return f?.act ? [f.act, ...f.rest] : resolveActs(i)
}
const quoteWho = (q: Quote) =>
  [t(`foreman.from.${q.from}`), q.round && t('foreman.round', { n: q.round }), q.id].filter(Boolean).join(' · ')
// What pressing an act does.
export const doesOf = (i: FactoryItem, a: AdvisedAct) => t(`foreman.does.${a}`, { usd: trimDollars(i.limits.maxUsd) })
export function foremanOf(i: FactoryItem): Foreman | null {
  const a = waitOf(i, 'hold')?.advice,
    acts = resolveActs(i)
  if (!a) return null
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
      rest: acts,
      talk,
      asks: a.state !== 'asked',
    }
  const act = a.act && acts.includes(a.act) ? a.act : undefined
  return {
    id: a.id,
    head: act ? t('foreman.advises', { act: resolveLabel(i, act) }) : t('foreman.unsure'),
    tone: '',
    reason: a.reason,
    ...(a.missing && { missing: a.missing }),
    ...(act && { act, does: doesOf(i, act) }),
    ...(a.note && { note: a.note }),
    ...(act === 'amend' && { amend: a.amend }),
    quotes: a.quotes.map((q) => ({ who: quoteWho(q), text: q.text })),
    rest: acts.filter((x) => x !== act),
    talk,
    asks: true,
  }
}
// The advice in a line, for a folded entry.
export const adviceLine = (f: Foreman) => [f.head, f.reason].filter(Boolean).join('. ')
// The human's word to the foreman, on the stop that the item was drawn with.
export const askForeman = (call: Client['call'], host: string, i: FactoryItem, text: string) =>
  orStale(
    call,
    host,
    i,
    call(host, 'factory.foreman_ask', {
      project: i.project,
      key: i.key,
      wait: waitOf(i, 'hold')?.id ?? '',
      text: text.trim(),
    }),
  )

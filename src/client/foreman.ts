// The foreman's advice on a parked item (protocol/factory-foreman.ts), as every screen says it. Its text and its quotes
// are untrusted: plain text.
import { t } from '../i18n/index.ts'
import { waitOf, type AdvisedAct, type FactoryItem, type Quote } from '../protocol.ts'
import { resolveActs, resolveLabel, trimDollars, type ResolveAct } from './lane.ts'

// head: its line; reason, missing: the model's words. act: the main button's, does: what pressing it does, hostd's own
// words. rest: the other acts.
export interface Foreman {
  head: string
  tone: '' | 'muted'
  reason?: string
  missing?: string
  act?: AdvisedAct
  does?: string
  note?: string
  quotes: { who: string; text: string }[]
  rest: ResolveAct[]
}
// The acts of a parked item with the advised one first: a screen without a main button offers them so.
export const advisedFirst = (i: FactoryItem) => {
  const f = foremanOf(i)
  return f?.act ? [f.act, ...f.rest] : resolveActs(i)
}
const quoteWho = (q: Quote) =>
  [t(`foreman.from.${q.from}`), q.round && t('foreman.round', { n: q.round }), q.id].filter(Boolean).join(' · ')
export function foremanOf(i: FactoryItem): Foreman | null {
  const a = waitOf(i, 'hold')?.advice,
    acts = resolveActs(i)
  if (!a) return null
  if (a.state !== 'ready')
    return {
      head: t(a.state === 'asked' ? 'foreman.asked' : a.why === 'limit' ? 'foreman.limit' : 'foreman.failed'),
      tone: 'muted',
      quotes: [],
      rest: acts,
    }
  const act = a.act && acts.includes(a.act) ? a.act : undefined
  return {
    head: act ? t('foreman.advises', { act: resolveLabel(i, act) }) : t('foreman.unsure'),
    tone: '',
    reason: a.reason,
    ...(a.missing && { missing: a.missing }),
    ...(act && { act, does: t(`foreman.does.${act}`, { usd: trimDollars(i.limits.maxUsd) }) }),
    ...(a.note && { note: a.note }),
    quotes: a.quotes.map((q) => ({ who: quoteWho(q), text: q.text })),
    rest: acts.filter((x) => x !== act),
  }
}

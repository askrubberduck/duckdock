// The foreman's own proposal (FactoryOffer) in the words that its card shows, for the app, the TUI and the CLI.
import { locale, t, tn } from '../i18n/index.ts'
import type { FactoryOffer } from '../protocol.ts'

type Answer = { label: string; does: string }
export interface OfferText {
  question: string
  lead: string
  yes: Answer
  no: Answer
  quotes: { by: string; text: string }[]
  cost?: string
  task?: string // the new task's whole text
}
const QUOTED = 5 // the newest
const day = (ts: number) => new Date(ts).toLocaleDateString(locale(), { day: 'numeric', month: 'long' })

export function offerText(o: FactoryOffer): OfferText {
  const base = {
    quotes: o.quotes.slice(-QUOTED).map((q) => ({
      by: [`${t(`foreman.from.${q.from}`)}, ${day(q.ts)}`, q.title].filter(Boolean).join(' · '),
      text: q.text,
    })),
    ...(o.usd > 0 && { cost: t('factory.offer.cost', { usd: `$${o.usd.toFixed(2)}` }) }),
  }
  switch (o.kind) {
    case 'rule':
      return {
        ...base,
        question: o.question,
        lead: tn('factory.offer.rule.lead', o.quotes.length),
        yes: { label: t('factory.offer.rule.yes'), does: `${o.rule} ${t('factory.offer.rule.yesDoes')}` },
        no: { label: t('factory.offer.rule.no'), does: t('factory.offer.rule.noDoes') },
      }
    case 'task':
      return {
        ...base,
        question: o.question,
        lead: o.why,
        yes: {
          label: t('factory.offer.task.yes'),
          does: t('factory.offer.task.yesDoes', { title: o.task.split('\n', 1)[0]! }),
        },
        no: { label: t('factory.offer.task.no'), does: t('factory.offer.task.noDoes') },
        task: o.task,
      }
    case 'first':
      return {
        ...base,
        question: t('factory.offer.first.q', { title: o.title }),
        lead: tn('factory.offer.first.lead', o.waits, { place: o.place }),
        yes: { label: t('factory.offer.first.yes'), does: t('factory.offer.first.yesDoes') },
        no: { label: t('factory.offer.first.no'), does: t('factory.offer.first.noDoes') },
      }
  }
}

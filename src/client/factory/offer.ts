// The foreman's own proposal (FactoryOffer) in the words that its card shows, for the app, the TUI and the CLI.
import { t, tn } from '../../i18n/index.ts'
import type { FactoryOffer } from '../../protocol.ts'
import { dayText } from '../time.ts'

const QUOTED = 5 // the newest

export const offerText = (o: FactoryOffer) => ({
  question: o.question,
  lead: tn('factory.offer.lead', o.quotes.length),
  yes: { label: t('factory.offer.yes'), does: `${o.rule} ${t('factory.offer.yesDoes')}` },
  no: { label: t('factory.offer.no'), does: t('factory.offer.noDoes') },
  quotes: o.quotes.slice(-QUOTED).map((q) => ({ by: `${t('foreman.from.human')}, ${dayText(q.ts)}`, text: q.text })),
  ...(o.usd > 0 && { cost: t('factory.offer.cost', { usd: `$${o.usd.toFixed(2)}` }) }),
})

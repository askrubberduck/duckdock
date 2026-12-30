// The menu of a new bot: a blank one on a host, or one that a kit offers.
import type { Helpers, Offer } from '../../client/bots/helpers.ts'
import { offerNote } from '../../client/bots/helpers.ts'
import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'

export function newBotItems(
  { hosts, offers }: Pick<Helpers, 'hosts' | 'offers'>,
  make: (host: string, o?: Offer) => void,
): MenuItems {
  const one = hosts.length === 1
  return [
    ...hosts.map((h) => ({ label: t('helper.new'), ...(!one && { hint: h }), act: () => make(h) })),
    ...(offers.length ? [null] : []),
    ...offers.map((o) => ({
      label: o.k.name,
      hint: [offerNote(o), !one && o.host].filter(Boolean).join(' · '),
      act: () => make(o.host, o),
    })),
  ]
}

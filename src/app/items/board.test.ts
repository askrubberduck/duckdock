import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import { labelMenu } from './board.ts'

test('labelMenu: read while unread, mute or unmute; open the ticket or the factory, copy the link when it can', () => {
  const did: string[] = []
  const a = {
    read: (k: string) => did.push(`read ${k}`),
    mute: (k: string, on: boolean) => did.push(`mute ${k} ${on}`),
    openTicket: (k: string) => did.push(`open ${k}`),
    openFactory: (k: string) => did.push(`factory ${k}`),
    copy: (x: string) => did.push(`copy ${x}`),
  }
  const items = labelMenu({ key: 'DD-1', unread: 2, muted: false, url: 'https://x/DD-1', onLine: true }, a)
  expect(items.map((x) => x?.label ?? null)).toEqual([
    t('board.markRead'),
    t('board.muteLabel'),
    null,
    t('board.openTicket'),
    t('board.openFactory'),
    t('board.copyLink'),
  ])
  for (const x of items) x?.act?.()
  expect(did).toEqual(['read DD-1', 'mute DD-1 true', 'open DD-1', 'factory DD-1', 'copy https://x/DD-1'])
  // nothing to open or copy: no separator either
  const m = labelMenu({ key: 'DD-1', unread: 0, muted: true }, { read: a.read, mute: a.mute, copy: a.copy })
  expect(m.map((x) => [x?.label, x?.disabled])).toEqual([
    [t('board.markRead'), true],
    [t('board.unmuteLabel'), undefined],
  ])
})

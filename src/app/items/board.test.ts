import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import { labelMenu } from './board.ts'

test('labelMenu: read while unread, mute or unmute, open the ticket when it can', () => {
  const did: string[] = []
  const a = {
    read: (k: string) => did.push(`read ${k}`),
    mute: (k: string, on: boolean) => did.push(`mute ${k} ${on}`),
    openTicket: (k: string) => did.push(`open ${k}`),
  }
  const items = labelMenu({ key: 'DD-1', unread: 2, muted: false }, a)
  expect(items.map((x) => x?.label ?? null)).toEqual([
    t('board.markRead'),
    t('board.muteLabel'),
    null,
    t('board.openTicket'),
  ])
  for (const x of items) x?.act?.()
  expect(did).toEqual(['read DD-1', 'mute DD-1 true', 'open DD-1'])
  const m = labelMenu({ key: 'DD-1', unread: 0, muted: true }, { read: a.read, mute: a.mute })
  expect(m.map((x) => [x?.label, x?.disabled])).toEqual([
    [t('board.markRead'), true],
    [t('board.unmuteLabel'), undefined],
  ])
})

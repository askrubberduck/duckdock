import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import { labelMenu } from './board.ts'

test('labelMenu: mute or unmute; open the factory, copy the link when it can', () => {
  const did: string[] = []
  const a = {
    mute: (k: string, on: boolean) => did.push(`mute ${k} ${on}`),
    openFactory: (k: string) => did.push(`factory ${k}`),
    copy: (x: string) => did.push(`copy ${x}`),
  }
  const items = labelMenu({ key: 'DD-1', muted: false, url: 'https://x/DD-1', onLine: true }, a)
  expect(items.map((x) => x?.label ?? null)).toEqual([
    t('board.muteLabel'),
    null,
    t('board.openFactory'),
    t('board.copyLink'),
  ])
  for (const x of items) x?.act?.()
  expect(did).toEqual(['mute DD-1 true', 'factory DD-1', 'copy https://x/DD-1'])
  // nothing to open or copy: no separator either
  const m = labelMenu({ key: 'DD-1', muted: true }, { mute: a.mute, copy: a.copy })
  expect(m.map((x) => x?.label)).toEqual([t('board.unmuteLabel')])
})

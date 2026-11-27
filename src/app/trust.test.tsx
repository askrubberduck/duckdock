import { expect, test } from 'bun:test'

import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { t } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import type { Project } from '../protocol.ts'
import { TrustIcon } from './settings-project.tsx'

const proj = (trustColor: Project['trustColor'], trustMode: Project['trustMode'] = 'ask'): Project => ({
  id: asProjectId('p'),
  path: '/x/p',
  name: 'p',
  git: true,
  createdAt: 0,
  trustMode,
  trustColor,
  origin: null,
  approvedOrigin: null,
  layout: 'workspaces',
})

test('TrustIcon: a shield per state in its role, labelled per state; open: a button to the project settings', () => {
  for (const [c, mode, role, d] of [
    ['green', 'trusted', 'ok', 'm9 12 2 2 4-4'],
    ['yellow', 'ask', 'warn', 'M12 8v4'],
    ['red', 'unsafe', 'err', 'm2 2 20 20'],
  ] as const) {
    const label = t('trust.label', { tip: t(`trust.${c}`), mode: t(`trust.mode.${mode}`) })
    const img = renderToStaticMarkup(<TrustIcon p={proj(c, mode)} />)
    expect(img).toContain(`class="trust ${role}"`)
    expect(img).toContain(`role="img" aria-label="${label}"`)
    expect(img).toContain(`d="${d}"`)
    let opened = 0,
      stopped = 0
    const btn = TrustIcon({ p: proj(c, mode), open: () => opened++ }) as ReactElement<any>
    const html = renderToStaticMarkup(btn)
    expect(html).toContain('<button')
    expect(html).toContain(`aria-label="${t('trust.open', { label })}"`)
    btn.props.onClick({ stopPropagation: () => stopped++ }) // the row under it keeps its own click
    expect([opened, stopped]).toEqual([1, 1])
  }
  expect(
    renderToStaticMarkup(
      <TrustIcon
        p={proj('grey')}
        open={() => {}}
      />,
    ),
  ).toBe('<span class="trust"></span>') // no file: the slot only
  expect(t('trust.label', { tip: 'x', mode: 'y' })).not.toContain('trust.')
})

import { expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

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

test('TrustIcon: each trust state in its own role, an unsafe or waiting one never as trusted', () => {
  for (const [c, mode, role] of [
    ['green', 'trusted', 'ok'],
    ['yellow', 'ask', 'warn'],
    ['red', 'unsafe', 'err'],
  ] as const)
    expect(renderToStaticMarkup(<TrustIcon p={proj(c, mode)} />)).toContain(`class="trust ${role}"`)
})

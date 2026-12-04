/** @jsxImportSource react */
// Settings › Artifacts: a pick goes to dock.json, the default as null; the list names only the projects whose own
// layers set a value, not those that take every host's, and an off line copy has its repository's.
import { expect, test } from 'bun:test'

import { act } from 'react'

import type { Group } from '../client/sidebar.ts'
import { t } from '../i18n/index.ts'
import { all } from './factory-harness.tsx'
import { setLinks } from './models.tsx'
import { host } from './phone-harness.tsx'
import { ArtifactsPage, ProjectOverrides } from './settings-artifacts.tsx'

test('a pick saves to dock.json, the default value as none; the lab off shows no values', async () => {
  const saved: unknown[] = []
  const page = () =>
    ArtifactsPage({
      dock: { commentWake: 'idle' },
      save: async (p) => void saved.push(p),
      bad: false,
      children: null,
    })
  setLinks({ labs: [] })
  const off = await host(page)
  const seg = (s: typeof off, name: string) => all(s.el()).find((e) => e.props.name === name)
  expect(seg(off, 'artifactCopy')).toBeUndefined()
  off.done()
  setLinks({ labs: ['artifacts'] })
  const on = await host(page)
  expect(seg(on, 'commentWake')!.props.value).toBe('idle')
  await act(async () => {
    seg(on, 'commentWake')!.props.onChange('always')
    seg(on, 'artifactCopy')!.props.onChange('off')
    await seg(on, 'artifactDir')!.props.save('docs/copies')
  })
  expect(saved).toEqual([{ commentWake: null }, { artifactCopy: false }, { artifactDir: 'docs/copies' }])
  on.done()
  setLinks({ labs: [] })
})

test('the overrides: own layers only, a copy apart when it differs, an off line one by its repository', async () => {
  const at = (name: string, id: string, connected = true) => ({ h: { name, connected }, p: { id } })
  const groups = [
    { key: 'o:g/web', name: 'web', on: [at('mac', 'w1'), at('box', 'w2')] },
    { key: 'o:g/all', name: 'all', on: [at('mac', 'a1')] },
    { key: 'o:g/far', name: 'far', on: [at('gone', 'f1', false)] },
  ] as unknown as Group[]
  const views: Record<string, unknown> = {
    w1: { effective: { artifactCopy: false, commentWake: 'always' }, from: { artifactCopy: 'local' } },
    w2: { effective: { artifactCopy: true }, from: {} },
    a1: { effective: { artifactCopy: false }, from: { artifactCopy: 'app' } },
  }
  const opened: unknown[] = []
  const s = await host(() =>
    ProjectOverrides({
      of: 'artifacts',
      client: { call: async (_: string, __: string, p: { project: string }) => views[p.project] } as never,
      groups,
      dock: { repos: { 'g/far': { artifactDir: 'docs/a' } } },
      ready: true,
      repoName: (g) => g.name,
      copyName: (_, o) => o.h.name,
      open: (g, o) => void opened.push([g.name, o.h.name]),
    }),
  )
  const rows = () => all(s.el()).filter((e) => Array.isArray(e.props.cells))
  await s.settle()
  expect(rows().map((r) => r.props.cells)).toEqual([
    ['web · mac', `${t('settings.project.artifactCopy')}: ${t('tui.off')}`],
    ['far', `${t('settings.project.artifactDir')}: docs/a`],
  ])
  expect(all(s.el()).some((e) => e.props.children === t('settings.overrides.unread', { hosts: 'gone' }))).toBe(true)
  rows()[1]!.props.action.props.onClick()
  expect(opened).toEqual([['far', 'gone']])
  s.done()
})

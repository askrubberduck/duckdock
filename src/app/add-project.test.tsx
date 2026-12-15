/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useState, type ReactElement, type ReactNode } from 'react'

import { live, setNotices } from '../client/notices.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import { HostError, type Project } from '../protocol.ts'
import { AddProject, type AddMode } from './add-project.tsx'
import { all, settle } from './factory-harness.tsx'

const duck = { id: asProjectId('p1'), name: 'duck', path: '/home/me/code/duck', git: true } as Project
const text = (n: ReactNode): string =>
  typeof n === 'string' || typeof n === 'number'
    ? String(n)
    : Array.isArray(n)
      ? n.map(text).join('')
      : n && typeof n === 'object' && 'props' in n
        ? text((n as ReactElement<any>).props.children)
        : ''

// The dialog on local with a fake call: answers by method, every call kept.
async function mount(mode: AddMode, answer: Record<string, (p: any) => unknown>, more: Project[] = [], local = [duck]) {
  const host = (name: string, projects: Project[]) => ({
    name,
    connected: true,
    projects,
    sessions: [],
    workspaces: [],
  })
  state.hosts = [host('local', local), ...(more.length ? [host('mac', more)] : [])] as never
  const calls: [string, any][] = [],
    opened: Project[] = [],
    wss: string[] = []
  const call = (async (_h: string, m: string, p: unknown) => (calls.push([m, p]), answer[m]!(p))) as never
  let el: ReactNode = null,
    q = ''
  function Host() {
    const [o, setO] = useState({ q: '~/code/', mode })
    q = o.q
    el = AddProject({
      call,
      host: 'local',
      q: o.q,
      mode: o.mode,
      set: (_h, q, mode) => setO({ q, mode }),
      add: async () => {},
      open: async (_h, p) => void opened.push(p),
      openWs: (_h, id) => void wss.push(id),
      close() {},
    })
    return <text>x</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await settle(r, 300) // past the match's 250 ms
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)
  const list = () => find((e) => typeof e.props.onPick === 'function' && Array.isArray(e.props.items))!
  const primary = () => find((e) => e.type === 'button' && e.props.className === 'btn solid')!
  const fire = async (f: () => void) => (await act(async () => f()), await settle(r, 300))
  return { calls, opened, wss, find, list, primary, fire, q: () => q, done: () => r.renderer.destroy() }
}
const ls = () => ({
  path: '/home/me/code',
  home: '/home/me',
  git: false,
  dirs: [{ name: 'duck', git: true }],
  truncated: false,
})
const nop = { preventDefault() {}, stopPropagation() {} }

test('a new folder is made inside the current one, then entered', async () => {
  const v = await mount('folder', { 'fs.list': ls, 'fs.mkdir': (p) => ({ path: p.path }) })
  const row = v.list().props.items.find((x: { label: string }) => x.label === t('add.newFolder'))
  await v.fire(() => v.list().props.onPick(row))
  const name = () => v.find((e) => e.type === 'input' && e.props['aria-label'] === t('add.newFolder'))!
  await v.fire(() => name().props.onChange({ target: { value: 'duck' } }))
  expect(name().props['aria-invalid']).toBe(true) // a folder there has the name
  await v.fire(() => name().props.onChange({ target: { value: 'play' } }))
  await v.fire(() => name().props.onKeyDown({ key: 'Enter', ...nop }))
  expect(v.calls.filter(([m]) => m === 'fs.mkdir')).toEqual([['fs.mkdir', { path: '~/code/play' }]])
  expect(v.q()).toBe('~/code/play/')
  v.done()
})

test('a repo picked from the gh list clones into root/name', async () => {
  const v = await mount('clone', {
    'forge.repos': () => ({
      owners: ['me'],
      repos: [{ name: 'me/site', source: 'me/site', private: true, updatedAt: '', description: '' }],
    }),
    'project.match': () => [],
    'project.clone': (p) => ({ ...duck, path: p.path }),
  })
  await v.fire(() => v.list().props.onPick({ id: 'me/site' }))
  await v.fire(() => v.primary().props.onClick())
  expect(v.calls.filter(([m]) => m === 'project.clone')).toEqual([
    ['project.clone', { url: 'me/site', path: '~/code/site' }],
  ])
  expect(v.calls.find(([m]) => m === 'project.match')?.[1]).toEqual({ origin: 'https://github.com/me/site.git' })
  expect(v.opened).toHaveLength(1)
  v.done()
})

test('owner/repo of a project added here opens it and clones nothing', async () => {
  const v = await mount('clone', {
    'forge.repos': () => ({ owners: ['me'], repos: [] }),
    'project.match': () => [duck],
    'project.clone': () => duck,
  })
  await v.fire(() => v.list().props.setQ('me/duck'))
  expect(text(v.primary().props.children)).toBe(t('add.open'))
  await v.fire(() => v.primary().props.onClick())
  expect(v.opened).toEqual([duck])
  expect(v.calls.some(([m]) => m === 'project.clone')).toBe(false)
  v.done()
})

test('gh missing or logged out: its text in a banner, and a URL still clones', async () => {
  const NO_GH = 'gh is not logged in; run `gh auth login` on this host'
  const v = await mount('clone', {
    'forge.repos': () => Promise.reject(new HostError('gh', NO_GH)),
    'project.match': () => [],
    'project.clone': (p) => ({ ...duck, path: p.path }),
  })
  expect(text(v.find((e) => e.props.className === 'banner warn')?.props.children)).toContain(NO_GH)
  const url = 'git@gitlab.example.org:infra/deploy-tools.git'
  await v.fire(() => v.list().props.setQ(url))
  await v.fire(() => v.list().props.onKey({ key: 'Enter', metaKey: true, ...nop }, undefined)) // ⌘Enter: the primary
  expect(v.calls.filter(([m]) => m === 'project.clone')).toEqual([
    ['project.clone', { url, path: '~/code/deploy-tools' }],
  ])
  v.done()
})

test('Clone waits for the match: an added repo typed and clicked at once opens, never clones', async () => {
  let answer = (_: Project[]) => {}
  const v = await mount('clone', {
    'forge.repos': () => ({ owners: ['me'], repos: [] }),
    'project.match': () => new Promise<Project[]>((r) => (answer = r)),
    'project.clone': () => duck,
  })
  await v.fire(() => v.list().props.setQ('me/duck'))
  expect(v.primary().props.disabled).toBe(true) // the match is out
  await v.fire(() => v.list().props.onKey({ key: 'Enter', metaKey: true, ...nop }, undefined))
  expect(v.calls.some(([m]) => m === 'project.clone')).toBe(false)
  await v.fire(() => answer([duck]))
  expect(text(v.primary().props.children)).toBe(t('add.open'))
  v.done()
})

test('from another host: a batch of 3 clones once, one at a time, a failure stops none, the one here is off', async () => {
  const git = (id: string, name: string) =>
    ({
      id: asProjectId(id),
      name,
      path: `/m/${name}`,
      git: true,
      approvedOrigin: `git@github.com:me/${name}.git`,
    }) as Project
  setNotices([])
  const v = await mount(
    'clone',
    {
      'forge.repos': () => ({ owners: [], repos: [] }),
      'project.match': () => [],
      'project.clone': (p) =>
        p.path === '~/code/b' ? Promise.reject(new Error('~/code/b exists already')) : { ...duck, path: p.path },
    },
    [git('m1', 'a'), git('m2', 'b'), git('m3', 'c'), git('m4', 'duck')],
    [{ ...duck, approvedOrigin: 'https://github.com/me/duck' }], // the same repo: here already
  )
  const chip = v.find((e) => e.type === 'button' && text(e.props.children) === t('add.fromHost', { host: 'mac' }))!
  await v.fire(() => chip.props.onClick())
  const every = v.list().props.items[0]
  expect(every.label).toBe(t('add.allBut', { n: 3 }))
  const here = v.list().props.items.find((x: { label: string }) => x.label === 'duck')
  expect([here.disabled, here.badge]).toEqual([true, t('add.here')])
  await v.fire(() => v.list().props.onPick(every))
  expect(text(v.primary().props.children)).toBe(t('add.cloneN', { n: 3 }))
  await v.fire(() => (v.primary().props.onClick(), v.primary().props.onClick())) // a double click: one batch
  expect(v.calls.filter(([m]) => m === 'project.clone')).toEqual(
    ['a', 'b', 'c'].map((n) => ['project.clone', { url: `git@github.com:me/${n}.git`, path: `~/code/${n}` }]),
  )
  const words = v
    .find((e) => e.props.className === 'pick-list')!
    .props.children.map(
      (row: ReactElement<any>) => all(row).find((e: ReactElement<any>) => typeof e.props.word === 'string')?.props.word,
    )
  expect(words).toEqual([t('add.st.ok'), t('add.st.err'), t('add.st.ok')])
  expect(text(v.find((e) => e.props.className === 'banner err')?.props.children)).toContain('~/code/b exists already')
  expect(live()).toEqual([]) // the dialog is open: its rows tell, no toast
  v.done()
})

test('New: project.create with the owner, then its first workspace opens', async () => {
  const v = await mount('new', {
    'forge.repos': () => ({ owners: ['me', 'org'], repos: [] }),
    'project.create': (p) => ({ project: { ...duck, name: p.name }, repo: { url: 'https://github.com/org/play' } }),
    'workspace.create': () => ({ id: 'w1' }),
  })
  const name = () => v.find((e) => e.type === 'input' && e.props['aria-invalid'] !== undefined)!
  await v.fire(() => name().props.onChange({ target: { value: 'play' } }))
  const box = () => v.find((e) => e.type === 'input' && e.props.type === 'checkbox')!
  await v.fire(() => box().props.onChange({ target: { checked: true } }))
  await v.fire(() => v.find((e) => e.props.label === t('add.owner'))!.props.onChange('org'))
  await v.fire(() => v.primary().props.onClick())
  expect(v.calls.filter(([m]) => m === 'project.create' || m === 'workspace.create')).toEqual([
    [
      'project.create',
      { name: 'play', parent: '~/code/', forge: { kind: 'github', owner: 'org' }, github: { owner: 'org' } },
    ],
    ['workspace.create', { project: duck.id, mode: 'worktree' }],
  ])
  expect(v.wss).toEqual(['w1'])
  v.done()
})

test('New: a GitHub failure is a toast, and the workspace still opens', async () => {
  setNotices([])
  const v = await mount('new', {
    'forge.repos': () => ({ owners: ['me'], repos: [] }),
    'project.create': () => ({ project: duck, repo: { error: 'HTTP 403' } }),
    'workspace.create': () => ({ id: 'w1' }),
  })
  const name = () => v.find((e) => e.type === 'input' && e.props['aria-invalid'] !== undefined)!
  await v.fire(() => name().props.onChange({ target: { value: 'play' } }))
  await v.fire(() =>
    v.find((e) => e.type === 'input' && e.props.type === 'checkbox')!.props.onChange({ target: { checked: true } }),
  )
  await v.fire(() => v.primary().props.onClick())
  expect(v.calls.find(([m]) => m === 'project.create')?.[1].forge).toEqual({ kind: 'github', owner: 'me' })
  expect(live().map((n) => n.text)).toEqual([t('add.repoFailed', { error: 'HTTP 403', forge: 'GitHub' })])
  expect(v.wss).toEqual(['w1'])
  v.done()
})

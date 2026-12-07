import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useEffect, useState, useSyncExternalStore } from 'react'

import { useLastOpen } from '../client/last.ts'
import { changed, getVersion, key, select, selectedRow, state, subscribe } from '../client/store.ts'
import type { HostState } from '../client/types.ts'

// The app's storage in a localStorage of the test's own.
const stored = new Map<string, string>()
globalThis.localStorage = {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
} as Storage
// prefs.ts run again, as another window (or the next start) would: its own prefs cache.
const fresh = (as: string): Promise<typeof import('./prefs.ts')> => import(`./prefs.ts?${as}`)
const other = await fresh('other-window') // a second window, open from the start
const { lastPref, prefs, setPrefs } = await import('./prefs.ts')
const remember = (l: object) => lastPref.save(l as never)

const host = {
  name: 'local',
  connected: true,
  projects: [],
  workspaces: [{ id: 'w1' }, { id: 'w2' }],
  sessions: [
    { id: 's1', workspace: { id: 'w1' } },
    { id: 's2', workspace: { id: 'w2' } },
  ],
} as unknown as HostState

// App's selection (main.tsx): the picked workspace, else the selected chat's; its chat if the selected one is in it. Once
// settled, what is open is its host's last (prefs.lastWs).
function App() {
  useSyncExternalStore(subscribe, getVersion)
  const [wsSel, setWsSel] = useState<string | null>(null)
  const picked = selectedRow()
  const wsKey = wsSel ?? (picked ? key(picked.host.name, picked.session.workspace.id) : null)
  const [h, ws] = wsKey?.split('/') ?? []
  const cur = picked && key(picked.host.name, picked.session.workspace.id) === wsKey ? picked : undefined
  const settled = useLastOpen(
    lastPref,
    h && ws ? { host: h, ws, ...(cur && { chat: cur.session.id }) } : null,
    (h, w, chat) => {
      setWsSel(key(h, w))
      if (chat) select(chat)
    },
  )
  useEffect(
    () => void (settled && h && ws && setPrefs({ host: h, lastWs: { ...prefs().lastWs, [h]: ws } })),
    [h, ws, settled],
  )
  return <text>{`${wsKey} ${cur?.key}`}</text>
}
// Mounted with these hosts; then runs, after which the hosts are these (connect's default selected).
async function load(mount: HostState[] = [host], then?: () => void, after = [host]) {
  state.hosts = mount
  state.selected = mount.find((x) => x.connected)?.sessions.length ? 'local/s1' : null
  const s = await testRender(<App />, { width: 40, height: 2 })
  const frames = async () => {
    for (let i = 0; i < 3; i++)
      await act(async () => {
        await Bun.sleep(20)
        await s.renderOnce()
      })
  } // the store's changes land within a frame
  await frames()
  if (then) {
    then()
    state.hosts = after
    if (!state.selected) select('local/s1')
    changed()
    await frames()
  }
  const shown = s.captureCharFrame().trim()
  s.renderer.destroy()
  return shown
}

test('the stored last chat, still there, is open on load', async () => {
  remember({ host: 'local', ws: 'w2', chat: 's2' })
  expect(await load()).toBe('local/w2 local/s2')
  expect(lastPref.load()).toEqual({ host: 'local', ws: 'w2', chat: 's2' })
})

test('a stored last chat that is gone: the usual first chat, which is then remembered', async () => {
  remember({ host: 'local', ws: 'w2', chat: 'removed' })
  expect(await load()).toBe('local/w1 local/s1')
  expect(lastPref.load()).toEqual({ host: 'local', ws: 'w1', chat: 's1' })
})

test('a workspace that was open without a chat opens without one', async () => {
  remember({ host: 'local', ws: 'w2' })
  expect(await load()).toBe('local/w2 undefined')
  expect(lastPref.load()).toEqual({ host: 'local', ws: 'w2' })
})

test('mounted before the first host list: decided once it is in, nothing written before', async () => {
  remember({ host: 'local', ws: 'w2', chat: 's2' })
  const before = JSON.stringify(lastPref.load())
  expect(await load([], () => expect(JSON.stringify(lastPref.load())).toBe(before))).toBe('local/w2 local/s2')
})

test('a stored layout keeps the chat focused last; one without its tree is refused', async () => {
  const { layoutPref } = await fresh('layout')
  const tree = { panes: ['chat:local/s1'], active: 'chat:local/s1' }
  // a workspace with no chat: its tree all the column, its width dragged, folded (⌘D)
  const column = {
    tree: { panes: ['panel:files'], active: 'panel:files' },
    focus: '',
    width: 520,
    strip: true as const,
  }
  layoutPref.save({ 'local/w1': { tree, focus: 'chat:local/s1', chat: 'chat:local/s1' }, 'local/w3': column })
  stored.set('duckdock.layout.2', JSON.stringify({ ...JSON.parse(stored.get('duckdock.layout.2')!), 'local/w2': {} }))
  expect((await fresh('layout-next')).layoutPref.load()).toEqual({
    'local/w1': { tree, focus: 'chat:local/s1', chat: 'chat:local/s1' },
    'local/w3': column,
  })
})

test("another window's prefs write does not put back an older last chat", async () => {
  remember({ host: 'local', ws: 'w2', chat: 's2' })
  other.setPrefs({ fontSize: 13 }) // that window's whole cached prefs, from before
  const next = await fresh('next-start')
  expect(next.lastPref.load()).toEqual({ host: 'local', ws: 'w2', chat: 's2' })
})

test('a remembered chat on a host that connects after local: opened once it is up, nothing overwritten meanwhile', async () => {
  const box = {
    name: 'box',
    connected: true,
    projects: [],
    workspaces: [{ id: 'w3' }],
    sessions: [{ id: 's3', workspace: { id: 'w3' } }],
  } as unknown as HostState
  remember({ host: 'box', ws: 'w3', chat: 's3' })
  const before = JSON.stringify(lastPref.load())
  const shown = await load(
    [host, { ...box, connected: false }],
    () => expect(JSON.stringify(lastPref.load())).toBe(before),
    [host, box],
  )
  expect(shown).toBe('box/w3 box/s3')
  expect(lastPref.load()).toEqual({ host: 'box', ws: 'w3', chat: 's3' })
})

test("restoring a remote chat leaves local's last workspace as it was, not the first selection's", async () => {
  const two = {
    ...host,
    workspaces: [{ id: 'l1' }, { id: 'l2' }],
    sessions: [
      { id: 's1', workspace: { id: 'l1' } },
      { id: 's2', workspace: { id: 'l2' } },
    ],
  } as unknown as HostState
  const box = {
    name: 'box',
    connected: true,
    projects: [],
    workspaces: [{ id: 'b1' }, { id: 'b2' }],
    sessions: [
      { id: 's3', workspace: { id: 'b1' } },
      { id: 's4', workspace: { id: 'b2' } },
    ],
  } as unknown as HostState
  setPrefs({ host: 'box', lastWs: { local: 'l2', box: 'b2' } })
  remember({ host: 'box', ws: 'b2', chat: 's4' })
  expect(await load([two, box])).toBe('box/b2 box/s4') // the store selected local/s1 first
  expect(prefs()).toMatchObject({ host: 'box', lastWs: { local: 'l2', box: 'b2' } })
})

/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import type { Session } from '../../protocol.ts'
import { asWorkspaceId } from '../../protocol/ids.ts'
import { isHostTab, tabActs, type TermTab } from '../acts/tabs.ts'
import { toolActs } from '../acts/tools.ts'
import type { Spaces } from '../hooks/use-spaces.ts'
import type { Screen } from '../overlay.ts'
import { HostTermPages } from './host-terms.tsx'
import { SpacePage } from './space-page.tsx'

const window = () => {
  let tabs: TermTab[] = [],
    screen: Screen | null = null
  const views: unknown[] = []
  const tabsRef = { current: tabs }
  const deps = {
    nextTab: { current: 1 },
    tabsRef,
    setView: (x: unknown) => views.push(x),
    setTabs: (f: (x: TermTab[]) => TermTab[]) => (tabsRef.current = tabs = f(tabs)),
    setScreen: (s: Screen | null) => (screen = s),
    leaveScreen: (when: (s: Screen) => boolean) => screen && when(screen) && (screen = null),
    call: async () => ({ tools: {}, agents: {} }),
    client: { hosts: () => [] },
  }
  const acts = tabActs(deps as never)
  return { acts, views, tools: toolActs({ ...deps, ...acts } as never), tabs: () => tabs, screen: () => screen }
}

// Regression: a login's tab had no workspace, so every workspace showed it.
test("a host's login has a page of its own and leaves with it; an MCP server's is its chat's workspace's", async () => {
  const w = window()
  await w.tools.login('box', 'opencode')
  const [login] = w.tabs()
  expect([isHostTab(login!), w.screen(), w.views]).toEqual([true, { k: 'term', pane: `t${login!.id}` }, []])
  const s = { id: 's1', agent: 'claude', workspace: { id: asWorkspaceId('w1'), dir: '/w' } } as unknown as Session
  await w.tools.mcpLogin('box', s, 'linear')
  const mcp = w.tabs()[1]!
  expect([isHostTab(mcp), mcp.ws, w.views]).toEqual([false, 'box/w1', [`t${mcp.id}`]])
  w.acts.closeTab(login!.id)
  expect(w.screen()).toBeNull()
  // another page shown: a login that ends leaves it
  await w.tools.login('box', 'opencode')
  const again = w.tabs().at(-1)!
  w.acts.openTab({ k: null, host: 'box', title: ['tab.login', { agent: 'x' }], argv: ['x'] })
  const shown = w.screen()
  w.acts.closeTab(again.id)
  expect(w.screen()).toEqual(shown)
})

const PAGE = {
  host: 'box',
  up: true,
  cmds: [],
  rows: [],
  shown: [],
  opened: new Set(),
  quick: null,
  acts: {},
  drag: {},
}

// Unmounted, a login's terminal is killed.
test('a page left hides, its terminal stays mounted', () => {
  const cmd = { id: 7, k: null, host: 'box', title: ['tab.login', { agent: 'Codex' }], argv: ['codex', 'login'] }
  const m = { ...PAGE, cmds: [cmd] }
  const html = (on: string | null) =>
    renderToStaticMarkup(
      <HostTermPages
        m={{ ...m, on } as unknown as Spaces}
        phone={false}
        menuOn={() => ({}) as never}
      />,
    ).match(/<section[^>]*>|class="term"/g)
  const spaces = '<section class="work" hidden="">' // the spaces' page, no terminal picked
  expect(html('t7')).toEqual([spaces, '<section class="work">', 'class="term"'])
  expect(html(null)).toEqual([spaces, '<section class="work" hidden="">', 'class="term"'])
})

// Regression: a tab swept for as long as any program was in front, an agent that waited for the human too.
test("a terminal's tab sweeps only while its program works; one that waits has its mark beside the icon", () => {
  const says = { a: { state: 'idle' }, b: { state: 'blocked', kind: 'permission' }, c: { state: 'working' } } as const
  const [term, said] = [(p: 'a') => ({ n: 1, busy: true, status: says[p] }), (p: 'a') => says[p]]
  const tree = { panes: ['a', 'b', 'c'], active: 'a' }
  const calls = {
    term,
    said,
    nameOf: String,
    rowName: () => 's',
    hostsOf: () => [],
    offline: () => false,
    ended: () => false,
  }
  const m = { ...PAGE, ...calls, rows: [{ id: 's', tree }], row: { id: 's', tree }, on: 'a' }
  const html = renderToStaticMarkup(
    <SpacePage
      m={m as unknown as Spaces}
      phone={false}
      menuOn={() => ({}) as never}
    />,
  )
  const tabs = html
    .split(/class="tab(?=[ "])/)
    .slice(1)
    .map((x) => [/^[^"]*run/.test(x), x.includes('<svg'), /aria-label="(Waits[^"]*)"/i.exec(x)?.[1]])
  expect(tabs).toEqual([
    [false, true, undefined],
    [false, true, 'waits for you (access)'],
    [true, true, undefined],
  ])
})

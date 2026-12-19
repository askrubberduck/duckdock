/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { asWorkspaceId } from '../ids.ts'
import type { Session } from '../protocol.ts'
import { isHostTab, tabActs, type TermTab } from './acts/tabs.ts'
import { toolActs } from './acts/tools.ts'
import type { HostTerms } from './hooks/use-host-terms.ts'
import { HostTermPages } from './host-terms.tsx'
import type { Overlay } from './overlay.ts'

const window = () => {
  let tabs: TermTab[] = [],
    overlay: Overlay | null = null
  const views: unknown[] = []
  const tabsRef = { current: tabs }
  const deps = {
    nextTab: { current: 1 },
    tabsRef,
    setView: (x: unknown) => views.push(x),
    setTabs: (f: (x: TermTab[]) => TermTab[]) => (tabsRef.current = tabs = f(tabs)),
    setOverlay: (x: Overlay | null | ((o: Overlay | null) => Overlay | null)) =>
      (overlay = typeof x === 'function' ? x(overlay) : x),
    call: async () => ({ tools: {}, agents: {} }),
    client: { hosts: () => [] },
  }
  const acts = tabActs(deps as never)
  return { acts, views, tools: toolActs({ ...deps, ...acts } as never), tabs: () => tabs, overlay: () => overlay }
}

// Regression: a login's tab had no workspace, so every workspace showed it.
test("a host's login has a page of its own and leaves with it; an MCP server's is its chat's workspace's", async () => {
  const w = window()
  await w.tools.login('box', 'opencode')
  const [login] = w.tabs()
  expect([isHostTab(login!), w.overlay(), w.views]).toEqual([true, { k: 'term', pane: `t${login!.id}` }, []])
  const s = { id: 's1', agent: 'claude', workspace: { id: asWorkspaceId('w1'), dir: '/w' } } as unknown as Session
  await w.tools.mcpLogin('box', s, 'linear')
  const mcp = w.tabs()[1]!
  expect([isHostTab(mcp), mcp.ws, w.views]).toEqual([false, 'box/w1', [`t${mcp.id}`]])
  w.acts.closeTab(login!.id)
  expect(w.overlay()).toBeNull()
  // another page shown: a login that ends leaves it
  await w.tools.login('box', 'opencode')
  const again = w.tabs().at(-1)!
  w.acts.openTab({ k: null, host: 'box', title: ['tab.login', { agent: 'x' }], argv: ['x'] })
  const shown = w.overlay()
  w.acts.closeTab(again.id)
  expect(w.overlay()).toEqual(shown)
})

// Unmounted, a login's terminal is killed.
test('a page left hides, its terminal stays mounted', () => {
  const cmd = { id: 7, k: null, host: 'box', title: ['tab.login', { agent: 'Codex' }], argv: ['codex', 'login'] }
  const m = { on: null, host: 'box', up: true, cmds: [cmd], ask: null, list: { terms: [], mine: [] }, client: {} }
  const html = (on: string | null) =>
    renderToStaticMarkup(<HostTermPages m={{ ...m, on } as unknown as HostTerms} />).match(
      /<section[^>]*>|class="term"/g,
    )
  expect(html('t7')).toEqual(['<section class="work">', 'class="term"'])
  expect(html(null)).toEqual(['<section class="work" hidden="">', 'class="term"'])
})

import { expect, test } from 'bun:test'

import { createElement, isValidElement } from 'react'
import { renderToString } from 'react-dom/server'

import { asSessionId } from '../ids.ts'
import type { TodoItem } from '../protocol.ts'
import { Chat } from './chat.tsx'

const list = (done: number): TodoItem[] =>
  ['Read the handler', 'Fix the guard', 'Run the tests'].map((text, i) => ({
    text,
    status: i < done ? 'done' : i === done ? 'active' : 'pending',
  }))

// The task list lives in the turn line (DD, the human 2026-12-15): its count, and no strip above the composer.
test('turn line: the task count while something is left, none after the turn', () => {
  const html = (status: 'working' | 'idle', todos: TodoItem[]) =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status,
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events: [{ session: asSessionId('s'), seq: 1, ts: 1000, type: 'turn_start', turn: 1 }],
        session: { todos },
      }),
    )
  expect(html('working', list(1))).toContain('tasks 1 of 3')
  expect(html('working', list(3))).not.toContain('tasks') // all done
  expect(html('idle', list(1))).not.toContain('class="working')
})

test("sidebar: a workspace row carries its chat's count while something is left", async () => {
  const { testRender } = await import('@opentui/react/test-utils')
  const { Sidebar } = await import('./side.tsx')
  const badge = async (todos?: TodoItem[]) => {
    const w = { id: 'w9', label: 'w9', branch: 'b', mode: 'worktree' }
    const h = {
      name: 'local',
      connected: true,
      sessions: [{ id: 's9', status: 'idle', workspace: w, ...(todos && { todos }) }],
      workspaces: [w],
    } as any
    const a = new Proxy(
      { wsAt: () => [{ h, p: { id: 'p', name: 'p' }, w }], factory: { on: false, open: () => {} } } as any,
      { get: (o, k) => o[k] ?? (() => undefined) },
    )
    let el: any
    const Host = () => (
      (el = Sidebar({
        behind: false,
        curHost: 'local',
        otherN: 0,
        needs: [],
        others: [],
        connecting: false,
        pinned: [],
        ugs: [{ id: 'g', name: 'G', color: 1, members: ['local/w9'] }],
        isLive: () => true,
        side: [],
        wsKey: null,
        projSel: null,
        flash: null,
        renaming: null,
        card: null,
        a,
      } as any)),
      createElement('text', null, 'side')
    )
    const s = await testRender(createElement(Host), { width: 10, height: 1 })
    s.renderer.destroy()
    const all = (n: any, out: any[] = []): any[] => (
      Array.isArray(n)
        ? n.forEach((x) => all(x, out))
        : isValidElement(n) && (out.push(n), all((n.props as any).children, out)),
      out
    )
    return all(el).find((x) => x.props.className === 'todo-prog')?.props.children
  }
  expect(await badge(list(1))).toBe('1/3')
  expect(await badge(list(3))).toBeUndefined() // all done
  expect(await badge()).toBeUndefined()
})

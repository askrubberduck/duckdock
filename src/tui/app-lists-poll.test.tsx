import { expect, test } from 'bun:test'

import { scope } from '../client/scope.ts'
import { state } from '../client/store.ts'
import { until } from '../test-hostd.ts'
import { fresh } from './app-harness.tsx'

// The one poll of PRs and tickets (client/use-lists-poll.ts; the human, 2026-11-29: tickets in both frontends): the TUI
// lists the tickets of every connected project's origin and the PRs of every git project at start, not only the open
// chat's (use-chat.ts asks that one).
test("the TUI polls every connected project's PRs and tickets at start", async () => {
  const h = await fresh()
  const up = state.hosts.filter((x) => x.connected)
  const origins = [
    ...new Set(up.flatMap((x) => x.projects.flatMap((p) => (p.approvedOrigin ? [p.approvedOrigin] : [])))),
  ]
  const git = up.flatMap((x) => x.projects.filter((p) => p.git).map((p) => `${x.name}/${p.id}`))
  expect(origins.length).toBeGreaterThan(1)
  await until(() => origins.every((o) => scope.read('lists').tickets[o]))
  await until(() => git.every((k) => scope.read('lists').prs[k]))
  for (const k of git)
    expect(
      h.calls.some(([host, m, p]) => m === 'pr.list' && `${host}/${(p as { project: string }).project}` === k),
    ).toBe(true)
})

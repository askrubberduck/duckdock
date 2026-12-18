import { expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import { placeOf, type Result, waitOf } from '../protocol.ts'
import { factoryScreen, failing, questionOf, type ScreenHosts } from './factory-screen.ts'
import { lineProject } from './lane-fixture.ts'
import { needsYou, queueIn, titleOf } from './lane.ts'
import { createMockClient } from './mock.ts'

const p1 = asProjectId('p1'),
  p3 = asProjectId('p3')

// The Factory screen's model, the app's and the TUI's (the human, 2026-11-29), over the mock's own factory.list: the
// board's cells, the YOU strip, the queue, the week's FAILED, the empty screen and the broken settings.
test('the factory screen: one model for both frontends, case by case', async () => {
  const c = createMockClient()
  const r = await c.call('local', 'factory.list', {}),
    known = c.hosts().find((h) => h.name === 'local')!.projects
  const hosts = (connected: string[]): ScreenHosts => ({
    connected,
    projectsOf: (h) => (h === 'local' ? known : []),
    sessionsOf: () => [],
  })
  const s = factoryScreen({ local: r }, hosts(['local']), Date.now())
  const keys = (xs: { i: { key: string } }[]) => xs.map((x) => x.i.key)

  // the queue in hostd's order (queueIn), a queued one it does not start (blocked) after; the week's FAILED by its phase
  const q = queueIn(r.items, p1).map((i) => i.key)
  expect(keys(s.queue).slice(0, q.length)).toEqual(q)
  expect(s.queue.length).toBeGreaterThan(q.length)
  expect(keys(s.failed)).toEqual(keys(s.toks.filter((x) => x.f.phase === 'FAILED')))
  expect(s.failed.length).toBeGreaterThan(0)
  // the YOU strip: a failure's first; each its question in a line
  const gate = s.yous.find((x) => placeOf(x.i) === 'proposed')!
  expect(questionOf(gate)).toBe(t('factory.q.gate', { title: titleOf(gate.i) }))
  expect(questionOf(gate, 'its form says')).toBe(t('factory.q.gate', { title: titleOf(gate.i) }))
  const plain = s.yous.find((x) => placeOf(x.i) === 'hold' && !waitOf(x.i, 'question') && !waitOf(x.i, 'dispute'))
  if (plain) expect(questionOf(plain, 'its form says')).toBe('its form says')
  const fails = s.yous.map((x) => failing(x.i)) // a failure's first
  expect(fails.indexOf(false) === -1 || fails.lastIndexOf(true) < fails.indexOf(false)).toBe(true)
  expect(s.counts.needs).toBe(needsYou(r, []))
  expect(s.cells.find((x) => x.id === 'you')!.text).toBe(`YOU ${s.counts.needs}`)

  // WIP: a host's cap once, however many of its projects show
  const two: Result<'factory.list'> = {
    ...r,
    host: { ...r.host, wip: 2 },
    projects: { ...r.projects, [p3]: lineProject({ config: r.projects[p1]!.config! }) },
  }
  const w = factoryScreen({ local: two }, hosts(['local']), Date.now())
  expect(w.projects.length).toBe(2)
  expect(w.cells.find((x) => x.id === 'work')!.text).toMatch(/\/2$/)

  // empty: once every connected host answered and no project is on a line; before, it loads
  const none: Result<'factory.list'> = { ...r, items: [], projects: {} }
  expect(factoryScreen({ local: none }, hosts(['local']), 0).none).toBe(true)
  expect(factoryScreen({ local: none }, hosts(['local', 'server-1']), 0).none).toBe(false)

  // broken settings: a project its host knows, the picked one's alone
  const bad = {
    ...r,
    projects: {
      [p1]: { ...r.projects[p1]!, settingsError: 'bad toml' },
      [asProjectId('p9')]: lineProject({ settingsError: 'bad toml' }),
    },
  }
  const broken = (project?: string) =>
    factoryScreen({ local: bad }, hosts(['local']), 0, { project }).broken.map((b) => b.id)
  expect([broken(), broken('local/p1'), broken('server-1/p2')]).toEqual([[p1], [p1], []])
})

// An item's class (factory.ts classesOf, limitsOf, fixClass): set once at go without a decide model (its kind's, else
// the default), the human's kept, the class's limits under the host's and the project's settings. Scripted agents.
import { afterEach, expect, test } from 'bun:test'

import { cleanup, line } from './hostd-harness.ts'

afterEach(cleanup)

test("no decide: the default class at go, or the kind's; the host's and the project's class settings merge key by key", async () => {
  const { c, p, item, enqueue } = await line('hang', { kinds: { plan: { class: 'light' } }, classes: {} })
  await enqueue('ENG-1')
  expect(await item('ENG-1')).toMatchObject({
    class: 'standard',
    classBy: 'default',
    limits: { maxUsd: 10, maxTurns: 30, reviewers: 2 }, // standard: the project's limits
  })
  await enqueue('ENG-2', 'x', { kind: 'plan' })
  expect(await item('ENG-2')).toMatchObject({ class: 'light', classBy: 'kind', limits: { maxUsd: 3, maxTurns: 10 } })
  await c.call('settings.setHost', {
    patch: { factory: { classes: { deep: { maxUsd: 40, maxTurns: 50, reviewers: 4 } } } },
  })
  await c.call('settings.setLocal', {
    project: p.id,
    patch: { factory: { classes: { deep: { maxTurns: 5, reviewers: 1 } } } },
  })
  expect(await c.call('factory.class', { project: p.id, key: 'ENG-1', class: 'deep' })).toMatchObject({
    class: 'deep',
    classBy: 'human',
    limits: { maxUsd: 40, maxTurns: 5, reviewers: 1 }, // the project's reviewers over the host's
  })
  await expect(c.call('factory.class', { project: p.id, key: 'ENG-1', class: 'huge' })).rejects.toThrow(
    'class must be one of light, standard, deep',
  )
}, 30_000)

test("the class's limits park the item; the human's class is kept across a new run, refused once the run is done", async () => {
  const { c, p, reach, item } = await line('dirty', {
    retries: 9,
    class: 'light',
    classes: { light: { maxTurns: 2, reviewers: 0 } },
  })
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-3' })
  const t = await reach('ENG-3', 'waiting-human')
  expect([t.reason, t.turns, t.class]).toEqual(['2 turns', 2, 'light'])
  await c.call('factory.class', { project: p.id, key: 'ENG-3', class: 'deep' })
  await c.call('factory.resolve', { project: p.id, key: 'ENG-3', to: 'dropped' })
  await expect(c.call('factory.class', { project: p.id, key: 'ENG-3', class: 'light' })).rejects.toThrow(
    'ENG-3 is dropped: its class is settled',
  )
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-3' })
  expect(await item('ENG-3')).toMatchObject({ run: 2, class: 'deep', classBy: 'human' })
}, 30_000)

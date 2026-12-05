import { expect, test } from 'bun:test'

import { tasksUnder, type Tasks } from '../../client/tasks.ts'
import { t } from '../../i18n/index.ts'
import type { Pop } from './pop.ts'
import { taskItems } from './tasks.ts'

// A task's subagent types (spawn.native duckdock) go from the row's text to the layer's list, deduped. The lower
// layers' list as typed pins nothing; a blank text gives an own list back to the layers under it.
test("a task's subagent types round-trip through its row in /subchats", async () => {
  const writes: object[] = []
  const prompt = async (own: Tasks) => {
    let pop: Pop | null = null
    const items = taskItems(
      { label: 'host', own, under: tasksUnder([]) },
      {
        write: async (x) => void writes.push(x),
        run: (p) => p,
        setPop: (p) => void (pop = typeof p === 'function' ? p(pop) : p),
      },
    )
    items.find((x) => x.left === `host ${t('task.search')}`)!.run!()
    const menu = pop as Pop | null
    if (menu?.k !== 'menu' || !menu.pick) throw new Error('no menu')
    const row = menu.pick.head!.find((h) => h.label.startsWith(t('task.types')))!
    await row.pick()
    const edit = pop as Pop | null
    if (edit?.k !== 'rename') throw new Error('no prompt')
    return { row: row.label, edit }
  }
  const preset = await prompt({})
  expect([preset.row, preset.edit.q, preset.edit.note]).toEqual([
    `${t('task.types')}: Explore`,
    'Explore',
    t('task.typesHint'),
  ])
  await preset.edit.save(' Explore ,')
  await preset.edit.save('Explore, Plan , Plan')
  const own = await prompt({ search: { types: ['Explore', 'Plan'] } })
  await own.edit.save('')
  expect(writes).toEqual([
    { tasks: { search: { types: ['Explore', 'Plan'] } } },
    { tasks: { search: { types: null } } },
  ])
})

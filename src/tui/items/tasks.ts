import { configName, same, slotOf } from '../../client/agents/models.ts'
import { taskModels, taskName, taskPatch, tasksUnder, typesPut, typesText, type Tasks } from '../../client/tasks.ts'
import { t } from '../../i18n/index.ts'
import { AGENTS, type ProjectId } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Item, Run, SetPop } from './pop.ts'

// The matrix (spawn.tasks) in /subchats and /trust, a task a row: enter opens its models (a pick adds one, or takes one
// off) with its switches, its text and its reset; the last row adds a task.
export function taskItems(
  {
    label,
    host,
    project,
    own = {},
    under,
  }: { label: string; host?: string; project?: ProjectId; own: Tasks | undefined; under: Tasks },
  { write, run, setPop }: { write: (patch: object) => Promise<unknown>; run: Run; setPop: SetPop },
): Item[] {
  const rows = tasksUnder([under, own])
  const put = (k: string, row: Parameters<typeof taskPatch>[1]) => write(taskPatch(k, row))
  const typed = (text: string, q: string, save: (v: string) => Promise<unknown>, note?: string) =>
    setPop({ k: 'rename', text: `${text}: `, q, save: async (v) => run(save(v.trim())), ...(note && { note }) })
  return [
    ...Object.entries(rows).map(([k, r]): Item => {
      const models = r.models ?? [],
        name = taskName(k)
      return {
        left: `${label} ${name}`,
        right: '',
        keep: true,
        run: () =>
          setPop((m) => ({
            k: 'menu',
            kind: 'modelPick',
            q: '',
            idx: 0,
            host,
            project,
            title: `${name} · ${label}`,
            pick: {
              agents: AGENTS,
              cur: null,
              head: [
                {
                  label: `${t('task.when')}: ${r.when ?? ''}`,
                  checked: false,
                  pick: async () => typed(t('task.when'), r.when ?? '', (v) => put(k, { when: v || null })),
                },
                {
                  label: `${t('task.types')}: ${typesText(r)}`,
                  checked: false,
                  pick: async () =>
                    typed(
                      t('task.types'),
                      typesText(r),
                      (v) => ((p) => (p ? put(k, p) : Promise.resolve()))(typesPut(v, under[k], own[k])),
                      t('task.typesHint'),
                    ),
                },
                { label: t('task.other'), checked: !!r.other, pick: () => put(k, { other: !r.other }) },
                { label: t('task.write'), checked: !!r.write, pick: () => put(k, { write: !r.write }) },
                ...(Object.hasOwn(own, k)
                  ? [
                      {
                        label: t(Object.hasOwn(under, k) ? 'task.reset' : 'task.delete'),
                        checked: false,
                        pick: () => put(k, null),
                      },
                    ]
                  : []),
                ...models.map((c) => ({
                  label: `${t('factorySettings.pool.remove')}: ${configName(c)}`,
                  checked: false,
                  pick: () => put(k, { models: models.filter((x) => x !== c) }),
                })),
              ],
              set: (c) => put(k, { models: [...models.filter((x) => !same(slotOf(x), slotOf(c))), c] }),
            },
            up: m ?? undefined,
          })),
        lines: [
          [
            [`  ${t('task.title')} · ${name}: `, C.dim],
            [taskModels(r), Object.hasOwn(own, k) ? C.text : C.dim],
            [r.types?.length ? `  ${typesText(r)}` : '', C.dim],
            [r.other ? `  ${t('task.other')}` : '', C.dim],
            [r.write ? `  ${t('task.write')}` : '', C.dim],
            ['  (enter)', C.dim],
          ],
        ],
      }
    }),
    {
      left: `${label} + ${t('task.add')}`,
      right: '',
      keep: true,
      run: () =>
        typed(t('task.name'), '', (v) => (v && !Object.hasOwn(rows, v) ? put(v, { when: '' }) : Promise.resolve())),
      lines: [[[`  + ${t('task.add')}  (enter)`, C.dim]]],
    },
  ]
}

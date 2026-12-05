// The matrix (TaskRow) as the app's and the TUI's settings show it, layer over layer.
import { t, type MsgKey } from '../i18n/index.ts'
import { configText, TASK_PRESETS, taskRows } from '../protocol.ts'
import type { TaskRow } from '../settings-schema.ts'

export type Tasks = Record<string, TaskRow>
// The rows of the layers, the lowest first, each key over the lower ones'.
export const tasksUnder = (layers: (Tasks | undefined)[]): Tasks =>
  layers.reduce<Tasks>(
    (a, l) => ({ ...a, ...Object.fromEntries(Object.entries(l ?? {}).map(([k, r]) => [k, { ...a[k], ...r }])) }),
    taskRows(),
  )
const NAMES: Record<string, MsgKey> = {
  search: 'task.search',
  plan: 'task.plan',
  code: 'task.code',
  routine: 'task.routine',
  review: 'task.review',
  opinion: 'task.opinion',
}
export const taskName = (k: string) => (Object.hasOwn(TASK_PRESETS, k) ? t(NAMES[k]!) : k)
export const taskModels = (r: TaskRow) =>
  r.models?.length ? r.models.map(configText).join(', ') : t('spawn.agentsAll')
// A row's subagent types as one text, and that text as the layer's patch: deduped; empty or the lower layers' list is
// no value of its own (null), and with none set already, no write at all (undefined): formatting pins no preset.
export const typesText = (r: TaskRow) => r.types?.join(', ') ?? ''
export const typesPut = (v: string, lower: TaskRow | undefined, own: TaskRow | undefined) => {
  const xs = [
    ...new Set(
      v
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ]
  const types = xs.length && xs.join() !== (lower?.types ?? []).join() ? xs : null
  return types === null && own?.types === undefined ? undefined : { types }
}
export const taskPatch = (k: string, row: Partial<Record<keyof TaskRow, unknown>> | null) => ({ tasks: { [k]: row } })

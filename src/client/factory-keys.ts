// Settings › Factory's one policy, for the app's page and the TUI's popup. Values come from settings.get (SettingsView);
// nothing here merges the layers again.
import {
  type AgentConfig,
  FACTORY_DEFAULTS,
  type LineModel,
  type LineTask,
  lineModels,
  patchAt,
  type SettingsLayer,
  type SettingsView,
} from '../protocol.ts'
import { tasksUnder } from './tasks.ts'

export type From = SettingsLayer | 'default'

const poolPatch = (k: LineTask, list: LineModel[]) => ({ factory: { tasks: { [k]: list } } })
// Its values in the edited layer (app: the app layer's, else the default; the host's: its own, else the app's) and each
// row's patch.
export function policyOf(v: Pick<SettingsView, 'app' | 'host'>, app: boolean) {
  const own = app ? undefined : v.host.factory
  // a task's list: the layer's own, else the one under it, else the matrix row's (lineModels)
  const pool = (k: LineTask): LineModel[] =>
    own?.tasks?.[k]?.length
      ? own.tasks[k]
      : v.app?.factory?.tasks?.[k]?.length
        ? v.app.factory.tasks[k]
        : lineModels({ tasks: tasksUnder([v.app?.tasks, app ? undefined : v.host.tasks]) }, k)
  const code = pool('code'),
    review = pool('review')
  const builder: AgentConfig = code[0] ?? { agent: 'claude' }
  return {
    builder,
    retries: own?.retries ?? v.app?.factory?.retries ?? FACTORY_DEFAULTS.retries,
    review: review.some((e) => !e.off),
    // entry 1 of the builder list; the others stay
    builderPatch: (c: AgentConfig) => poolPatch('code', [c, ...code.slice(1)]),
    retriesPatch: (n: number) => patchAt('retries', n),
    // the list never empty (lineModels: the default reviewers); off: every entry off, and hostd parks each diff for
    // the human, as an empty list falls back to the defaults; on: every entry on again
    reviewPatch: (on: boolean) =>
      poolPatch('review', on ? review.map(({ off: _, ...x }) => x) : review.map((x) => ({ ...x, off: true as const }))),
  }
}

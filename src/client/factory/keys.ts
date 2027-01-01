// Settings › Factory's one policy, for the app's page and the TUI's popup. Values come from settings.get (SettingsView);
// nothing here merges the layers again.
import { t } from '../../i18n/index.ts'
import {
  type AgentConfig,
  type LineModel,
  type LineTask,
  lineModels,
  type SettingsLayer,
  type SettingsView,
} from '../../protocol.ts'
import { taskPatch, tasksUnder } from '../tasks.ts'

export type From = SettingsLayer | 'default'
// The layer a value comes from, in words. copy: the project copy's name, whose own layer is local.
export const layerWord = (f: From, copy: string) =>
  f === 'local' ? t('factorySettings.from.local', { copy }) : t(`factorySettings.from.${f}`)

// A host's own policy values, which win over the app layer's on that host: the line's lists, the
// matrix rows they fall back to. OWN_CLEAR drops them from the host's layer.
type HostLayer = SettingsView['host']
export const ownPolicy = (h: HostLayer | undefined) =>
  !!h
  && (!!h.factory?.tasks?.code?.length
    || !!h.factory?.tasks?.review?.length
    || !!h.tasks?.code?.models
    || !!h.tasks?.routine?.models
    || !!h.tasks?.review?.models)
export const OWN_CLEAR = {
  factory: { tasks: null },
  tasks: { code: { models: null }, routine: { models: null }, review: { models: null } },
}
// Its values in the edited layer (app: the app layer's, else the default; the host's: its own, else the app's) and each
// row's patch.
export function policyOf(v: Pick<SettingsView, 'app' | 'host'>, app: boolean) {
  const own = app ? undefined : v.host.factory
  const tasks = tasksUnder([v.app?.tasks, app ? undefined : v.host.tasks])
  // a task's list: the layer's own, else the one under it, else the matrix row's (lineModels). A list is written back
  // where it came from: a line's own list to factory.tasks, a matrix row's to that row (a copy would stop following
  // it); with neither, the builder's to the matrix (its source since the line took its models from there), the
  // reviewers' defaults to factory.tasks.
  const pool = (k: LineTask) => {
    const list: LineModel[] = own?.tasks?.[k]?.length
      ? own.tasks[k]
      : v.app?.factory?.tasks?.[k]?.length
        ? v.app.factory.tasks[k]
        : lineModels({ tasks }, k)
    const line = !!own?.tasks?.[k]?.length || !!v.app?.factory?.tasks?.[k]?.length
    const matrix = !line && (!!tasks[k]?.models?.length || k === 'code')
    return {
      list,
      // an entry off: the line's own list alone keeps it (a matrix row's models have no off)
      patch: (xs: LineModel[]) =>
        matrix && !xs.some((x) => x.off) ? taskPatch(k, { models: xs }) : { factory: { tasks: { [k]: xs } } },
    }
  }
  const { list: code, patch: codePatch } = pool('code'),
    { list: review, patch: reviewPut } = pool('review')
  const builder: AgentConfig = code[0] ?? { agent: 'claude' }
  return {
    builder,
    review: review.some((e) => !e.off),
    // entry 1 of the builder list; the others stay
    builderPatch: (c: AgentConfig) => codePatch([c, ...code.slice(1)]),
    // the list never empty (lineModels: the default reviewers); off: every entry off, and hostd parks each diff for
    // the human, as an empty list falls back to the defaults; on: every entry on again
    reviewPatch: (on: boolean) =>
      reviewPut(on ? review.map(({ off: _, ...x }) => x) : review.map((x) => ({ ...x, off: true as const }))),
  }
}

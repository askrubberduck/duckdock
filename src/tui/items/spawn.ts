import { same, slotOf } from '../../client/agents/models.ts'
import {
  nativeHint,
  SPAWN_MODES,
  SPAWN_NATIVE,
  SPAWN_KEYS,
  spawnPatch,
  spawnWord,
  type SpawnKey,
} from '../../client/spawn.ts'
import { t } from '../../i18n/index.ts'
import { AGENTS, type ProjectId } from '../../protocol.ts'
import type { SpawnSettings } from '../../schema/settings.ts'
import { C } from '../views.tsx'
import type { Cell, Item, Run, SetPop } from './pop.ts'

// The bounds of a chat's subchats (SpawnSettings) in /subchats and /trust, a key a row: enter changes it, and after
// its last value gives the layers' under it back (agents: a pick adds a model, or takes one off).
export function spawnItems(
  {
    label,
    host,
    project,
    own,
    under,
    inherit = t('settings.asAllHosts'),
  }: {
    label: string
    host?: string
    project?: ProjectId
    own: SpawnSettings | undefined
    under: SpawnSettings
    inherit?: string // the link back's word: a host's by default; a project's, projectInherit's
  },
  { write, run, setPop }: { write: (patch: object) => Promise<unknown>; run: Run; setPop: SetPop },
): Item[] {
  const eff = { ...under, ...own }
  const put = <K extends SpawnKey>(k: K, v: SpawnSettings[K] | null) => run(write(spawnPatch(k, v)))
  const typed = (k: 'max' | 'maxUsd') => () =>
    setPop({
      k: 'rename',
      text: `${t(`spawn.${k}`)}: `,
      q: own?.[k] === undefined ? '' : String(own[k]),
      save: async (v) => {
        const n = Number(v)
        // not a number: hostd refuses it as typed (JSON would make it a reset)
        return run(write({ spawn: { [k]: v.trim() ? (Number.isFinite(n) ? n : v) : null } }))
      },
    })
  const agents = eff.agents ?? []
  const act: Record<SpawnKey, () => unknown> = {
    // each in turn, then as the layers under it
    mode: () => put('mode', SPAWN_MODES[own?.mode === undefined ? 0 : SPAWN_MODES.indexOf(own.mode) + 1] ?? null),
    native: () =>
      put('native', SPAWN_NATIVE[own?.native === undefined ? 0 : SPAWN_NATIVE.indexOf(own.native) + 1] ?? null),
    agents: () =>
      setPop((m) => ({
        k: 'menu',
        kind: 'modelPick',
        q: '',
        idx: 0,
        host,
        project,
        title: `${t('spawn.agents')} · ${label}`,
        pick: {
          agents: AGENTS,
          cur: null,
          head: [
            ...(own?.agents
              ? [
                  {
                    label: inherit,
                    checked: false,
                    pick: () => write(spawnPatch('agents', null)),
                  },
                ]
              : []),
            ...agents.map((c) => ({
              label: `${t('factorySettings.pool.remove')}: ${spawnWord('agents', { agents: [c] })}`,
              checked: false,
              pick: () =>
                write(
                  spawnPatch(
                    'agents',
                    agents.filter((x) => x !== c),
                  ),
                ),
            })),
          ],
          set: (c) => write(spawnPatch('agents', [...agents.filter((x) => !same(slotOf(x), slotOf(c))), c])),
        },
        up: m ?? undefined,
      })),
    tasks: () => put('tasks', own?.tasks === undefined ? true : own.tasks ? false : null),
    write: () => put('write', own?.write === undefined ? true : own.write ? false : null),
    max: typed('max'),
    maxUsd: typed('maxUsd'),
  }
  return SPAWN_KEYS.map((k): Item => ({
    left: `${label} ${t(`spawn.${k}`)}${k === 'native' ? ` · ${t('settings.beta')}` : k === 'tasks' ? ` · ${t('settings.experimental')}` : ''}`,
    right: '',
    keep: true,
    run: act[k],
    lines: [
      [
        [`  ${t('spawn.title')} · ${t(`spawn.${k}`)}: `, C.dim],
        [spawnWord(k, eff), own?.[k] === undefined ? C.dim : C.text],
        ['  (enter)', C.dim],
      ],
      ...(k === 'native'
        ? [[[`  ${nativeHint(!!eff.tasks)}`, C.dim] as Cell]]
        : k === 'tasks'
          ? [[[`  ${t('spawn.tasksHint')}`, C.dim] as Cell]]
          : []),
    ],
  }))
}

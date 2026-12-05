// The bounds of a chat's subchats (SpawnSettings) as the app's and the TUI's settings show them, layer over layer.
import { t } from '../i18n/index.ts'
import { MAX_STARTS } from '../protocol.ts'
import type { SpawnSettings } from '../settings-schema.ts'
import { configName } from './models.ts'

export const SPAWN_MODES = ['off', 'ask', 'on'] as const
export const SPAWN_NATIVE: readonly NonNullable<SpawnSettings['native']>[] = ['as-is', 'agent', 'duckdock']
export type SpawnKey = keyof SpawnSettings
// The rows in order; native only with the Labs' subagents on.
export const spawnKeys = (native: boolean): SpawnKey[] =>
  native ? ['mode', 'native', 'agents', 'write', 'max', 'maxUsd'] : ['mode', 'agents', 'write', 'max', 'maxUsd']
// What the layers give where a layer over them says nothing, the lowest first.
export const spawnUnder = (layers: (SpawnSettings | undefined)[]) =>
  ({
    mode: 'on' as const,
    native: 'as-is' as const,
    write: false,
    max: MAX_STARTS,
    ...(Object.assign({}, ...layers) as SpawnSettings),
  }) satisfies SpawnSettings
// The built-in subagents' row hint. duckdock picks needs the Labs' tasks (hostd: tasksOf); without them it is agent.
export const nativeHint = (tasks: boolean) =>
  [t('spawn.nativeHint'), t('spawn.nativeHintDuckdock'), !tasks && t('spawn.nativeNoTasks', { lab: t('labs.tasks') })]
    .filter(Boolean)
    .join(' ')
// A key's value in words.
export const spawnWord = (k: SpawnKey, s: SpawnSettings): string =>
  k === 'mode'
    ? t(`spawn.mode.${s.mode ?? 'on'}`)
    : k === 'native'
      ? t(`spawn.native.${s.native ?? 'as-is'}`)
      : k === 'agents'
        ? s.agents?.length
          ? s.agents.map(configName).join(', ')
          : t('spawn.agentsAll')
        : k === 'write'
          ? t(s.write ? 'tui.on' : 'tui.off')
          : k === 'max'
            ? String(s.max ?? MAX_STARTS)
            : s.maxUsd === undefined
              ? t('spawn.noLimit')
              : `$${s.maxUsd}`
export const spawnPatch = <K extends SpawnKey>(k: K, v: SpawnSettings[K] | null) => ({ spawn: { [k]: v } })

/** @jsxImportSource react */
// The bounds of a chat's subchats (SpawnSettings): all hosts', a host's and a project's, each key over the layers under it.
import { useState, type ReactNode } from 'react'

import { configName, configOf, slotOf } from '../../client/agents/models.ts'
import { nativeHint, SPAWN_MODES, SPAWN_NATIVE, spawnPatch, spawnWord, type SpawnKey } from '../../client/spawn.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { configText, type AgentConfig, type ProjectId } from '../../protocol.ts'
import type { SpawnSettings } from '../../schema/settings.ts'
import { ModelMenu } from '../agents/models.tsx'
import { loadout } from '../shared-prefs.ts'
import { Seg } from '../ui/menu.tsx'
import { IconButton, Switch } from '../ui/ui.tsx'
import { AutoField, Err, Mark, Over, Row, Sec, useSave } from './kit.tsx'

export function SpawnSec({
  call,
  host,
  project,
  own,
  under,
  write,
  base,
  off,
  inherit,
  children,
}: {
  call: Client['call']
  host: string // whose models the menus list
  project?: ProjectId
  own: SpawnSettings | undefined // the layer edited
  under: SpawnSettings // the layers under it, folded
  write: (patch: unknown) => Promise<unknown>
  base?: boolean // the lowest layer: its controls alone, its first rows under the page's own heading
  off?: boolean
  inherit?: string // a project layer's link back (projectInherit); none: a host's, the host pair
  children?: ReactNode // the task table (TasksSec), under the switch that turns it on
}) {
  const s = useSave()
  const [last, setLast] = useState<SpawnKey>() // the row that says how its save went
  const put = <K extends SpawnKey>(k: K, v: SpawnSettings[K] | null) => (
    setLast(k),
    s.go(() => write(spawnPatch(k, v)))
  )
  const eff = { ...under, ...own }
  const row = (k: SpawnKey, control: ReactNode) => (
    <>
      <Row
        id={`spawn-${k}`}
        title={t(`spawn.${k}`)}
        desc={k === 'native' ? nativeHint(!!eff.tasks) : t(`spawn.${k}Hint`)}
        tag={k === 'native' && <span className="lab-tag beta">{t('settings.beta')}</span>}
        mark={last === k && <Mark s={s} />}
      >
        <fieldset
          className="spawn-ctl"
          disabled={off || s.busy}
        >
          {base ? (
            control
          ) : (
            <Over
              own={own?.[k] !== undefined}
              inherited={spawnWord(k, under)}
              label={t(`spawn.${k}`)}
              words={inherit ? { own: t('settings.ownProject'), inherit } : undefined}
              onOwn={() => void put(k, under[k] ?? (k === 'agents' ? [] : k === 'maxUsd' ? 10 : undefined))}
              onInherit={() => void put(k, null)}
            >
              {control}
            </Over>
          )}
        </fieldset>
      </Row>
      {last === k && <Err e={s.err} />}
    </>
  )
  const agents = eff.agents ?? [],
    first = loadout()[0] ?? { agent: 'claude' as const, model: '' }
  const menu = (c: AgentConfig, set: (c: AgentConfig) => void, label?: string) => (
    <ModelMenu
      call={call}
      host={host}
      project={project}
      value={slotOf(c)}
      set={(x) => set(configOf(x))}
      label={label}
      note={t('spawn.agents')}
    />
  )
  const starts = (
    <>
      {row(
        'mode',
        <Seg
          name="spawn-mode"
          label={t('spawn.mode')}
          value={eff.mode ?? 'on'}
          options={SPAWN_MODES.map((v) => ({ value: v, label: t(`spawn.mode.${v}`) }))}
          onChange={(v) => void put('mode', v)}
        />,
      )}
      {row(
        'native',
        <Seg
          name="spawn-native"
          label={t('spawn.native')}
          value={eff.native ?? 'as-is'}
          options={SPAWN_NATIVE.map((v) => ({ value: v, label: t(`spawn.native.${v}`) }))}
          onChange={(v) => void put('native', v)}
        />,
      )}
    </>
  )
  return (
    <>
      {base ? (
        starts
      ) : (
        <Sec
          id="spawn"
          title={t('spawn.title')}
          note={t('spawn.note')}
        >
          {starts}
        </Sec>
      )}
      <Sec
        id="spawn-bounds"
        title={t('spawn.bounds')}
      >
        {row(
          'agents',
          <span className="hrow flex-wrap">
            {!agents.length && <span className="muted">{t('spawn.agentsAll')}</span>}
            {agents.map((c, i) => (
              <span
                key={`${i}:${configText(c)}`}
                className="row"
              >
                {menu(
                  c,
                  (x) =>
                    void put(
                      'agents',
                      agents.map((y, j) => (j === i ? x : y)),
                    ),
                )}
                <IconButton
                  icon="trash"
                  label={`${t('factorySettings.pool.remove')}: ${configName(c)}`}
                  onClick={() =>
                    void put(
                      'agents',
                      agents.filter((_, j) => j !== i),
                    )
                  }
                />
              </span>
            ))}
            {menu(configOf(first), (x) => void put('agents', [...agents, x]), `+ ${t('spawn.addModel')}`)}
          </span>,
        )}
        {row(
          'write',
          <Switch
            name="spawn-write"
            aria-label={t('spawn.write')}
            checked={!!eff.write}
            onChange={(e) => void put('write', e.target.checked)}
          />,
        )}
        {row(
          'max',
          <AutoField
            label=""
            aria-label={t('spawn.max')}
            name="spawn-max"
            type="number"
            min={1}
            max={50}
            value={own?.max === undefined ? '' : String(own.max)}
            placeholder={String(under.max)}
            save={(x) => put('max', x ? Number(x) : null)}
          />,
        )}
        {row(
          'maxUsd',
          <AutoField
            label=""
            aria-label={t('spawn.maxUsd')}
            name="spawn-usd"
            type="number"
            min={0}
            value={own?.maxUsd === undefined ? '' : String(own.maxUsd)}
            placeholder={t('spawn.noLimit')}
            save={(x) => put('maxUsd', x ? Number(x) : null)}
          />,
        )}
      </Sec>
      <Sec
        id="spawn-models"
        title={t('task.routing')}
        head={<span className="lab-tag">{t('settings.experimental')}</span>}
      >
        {row(
          'tasks',
          <Switch
            name="spawn-tasks"
            aria-label={t('spawn.tasks')}
            checked={!!eff.tasks}
            onChange={(e) => void put('tasks', e.target.checked)}
          />,
        )}
        {children}
      </Sec>
    </>
  )
}

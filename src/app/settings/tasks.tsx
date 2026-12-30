/** @jsxImportSource react */
// The matrix (spawn.tasks): what a subchat that a chat starts by a task name runs. All hosts', a host's and a project's.
import { useState, type ReactNode } from 'react'

import { configName, configOf, slotOf } from '../../client/agents/models.ts'
import { taskName, taskPatch, tasksUnder, typesPut, typesText, type Tasks } from '../../client/tasks.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { configText, type AgentConfig, type ProjectId } from '../../protocol.ts'
import { ModelMenu } from '../agents/models.tsx'
import { loadout } from '../shared-prefs.ts'
import { Chev } from '../ui/icons.tsx'
import { IconButton, Switch } from '../ui/ui.tsx'
import { AutoField, Err, Mark, useSave, useSecRef } from './kit.tsx'

export function TasksSec({
  call,
  host,
  project,
  own = {},
  under,
  write,
  off,
}: {
  call: Client['call']
  host: string // whose models the menus list
  project?: ProjectId
  own: Tasks | undefined // the layer edited
  under: Tasks // the layers under it, folded (tasksUnder)
  write: (patch: unknown) => Promise<unknown>
  off?: boolean
}) {
  const s = useSave()
  const ref = useSecRef<HTMLElement>('tasks')
  const [name, setName] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const put = (k: string, row: Parameters<typeof taskPatch>[1]) => s.go(() => write(taskPatch(k, row)))
  const rows = tasksUnder([under, own])
  const first = loadout()[0] ?? { agent: 'claude' as const, model: '' }
  const menu = (c: AgentConfig, set: (c: AgentConfig) => void, note: string, label?: string) => (
    <ModelMenu
      call={call}
      host={host}
      project={project}
      value={slotOf(c)}
      set={(x) => set(configOf(x))}
      label={label}
      note={note}
    />
  )
  const add = () => {
    const k = name.trim()
    if (k && !Object.hasOwn(rows, k)) void put(k, { when: '' }).then((ok) => ok && (setName(''), setOpen(k)))
  }
  const entries = Object.entries(rows)
  // a body line: its label in the 130px column, the control beside it (the design's acc-body)
  const line = (label: string, ctl: ReactNode) => (
    <div className="setting-row compact">
      <span className="xs muted">{label}</span>
      {ctl}
    </div>
  )
  return (
    <section
      ref={ref}
      id="sec-tasks"
      className="vstack gap-3"
    >
      <div className="hrow gap-2 items-baseline">
        <span className="xs muted">{t('task.note')}</span>
        <span className="lab-tag">{t('settings.experimental')}</span>
        <Mark s={s} />
      </div>
      <Err e={s.err} />
      <fieldset
        className="spawn-ctl vstack gap-3"
        disabled={off || s.busy}
      >
        {entries.map(([k, r]) => {
          const models = r.models ?? [],
            label = taskName(k),
            on = open === k
          return (
            <div
              key={k}
              className={`acc-item${on ? ' open' : ''}`}
            >
              <button
                type="button"
                className="acc-head task-head"
                aria-expanded={on}
                onClick={() => setOpen(on ? null : k)}
              >
                <b className="trunc">{label}</b>
                <span className="meta trunc">
                  {models.length ? models.map(configName).join(' → ') : t('spawn.agentsAll')}
                </span>
                <span className="meta">
                  {[t(r.write ? 'task.write' : 'task.readOnly'), r.other && t('task.other')]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <Chev />
              </button>
              {on && (
                <div className="acc-body">
                  {line(
                    t('task.when'),
                    <AutoField
                      label=""
                      aria-label={`${label}: ${t('task.when')}`}
                      name={`task-when-${k}`}
                      value={r.when ?? ''}
                      save={(x) => put(k, { when: x || null })}
                    />,
                  )}
                  {line(
                    t('task.types'),
                    <AutoField
                      label=""
                      aria-label={`${label}: ${t('task.types')}`}
                      title={t('task.typesHint')}
                      placeholder="Explore"
                      name={`task-types-${k}`}
                      value={typesText(r)}
                      save={(x) => ((p) => (p ? put(k, p) : Promise.resolve(true)))(typesPut(x, under[k], own[k]))}
                    />,
                  )}
                  {line(
                    t('task.models'),
                    <span className="hrow flex-wrap">
                      {!models.length && <span className="muted">{t('spawn.agentsAll')}</span>}
                      {models.map((c, i) => (
                        <span
                          key={`${i}:${configText(c)}`}
                          className="hstack gap-1"
                        >
                          <span className="meta">{i + 1}.</span>
                          {menu(c, (x) => void put(k, { models: models.map((y, j) => (j === i ? x : y)) }), label)}
                          <IconButton
                            icon="x"
                            label={`${t('factorySettings.pool.remove')}: ${configName(c)}`}
                            onClick={() => void put(k, { models: models.filter((_, j) => j !== i) })}
                          />
                        </span>
                      ))}
                      {menu(
                        configOf(first),
                        (x) => void put(k, { models: [...models, x] }),
                        label,
                        `+ ${t('spawn.addModel')}`,
                      )}
                    </span>,
                  )}
                  {line(
                    t('task.rights'),
                    <span className="hrow gap-4">
                      {(['write', 'other'] as const).map((f) => (
                        <label
                          key={f}
                          className="check xs"
                        >
                          <Switch
                            name={`task-${f}-${k}`}
                            aria-label={`${label}: ${t(`task.${f}`)}`}
                            checked={!!r[f]}
                            onChange={(e) => void put(k, { [f]: e.target.checked })}
                          />
                          {t(`task.${f}`)}
                        </label>
                      ))}
                      <span className="grow" />
                      {Object.hasOwn(own, k) && (
                        <button
                          type="button"
                          className="btn ghost sm"
                          aria-label={`${label}: ${t(Object.hasOwn(under, k) ? 'task.reset' : 'task.delete')}`}
                          onClick={() => void put(k, null)}
                        >
                          {Object.hasOwn(under, k) ? t('task.reset') : t('task.delete')}
                        </button>
                      )}
                    </span>,
                  )}
                </div>
              )}
            </div>
          )
        })}
        <div className="hrow gap-2">
          <input
            className="input mono"
            name="task-name"
            value={name}
            placeholder={t('task.name')}
            aria-label={t('task.name')}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
          />
          <button
            type="button"
            className="btn sm"
            disabled={!name.trim()}
            onClick={add}
          >
            + {t('task.add')}
          </button>
        </div>
      </fieldset>
    </section>
  )
}

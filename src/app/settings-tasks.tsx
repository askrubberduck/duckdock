/** @jsxImportSource react */
// The matrix (Labs): what a subchat that a chat starts by a task name runs. All hosts', a host's and a project's.
import { useState } from 'react'

import { configName, configOf, slotOf } from '../client/models.ts'
import { taskName, taskPatch, tasksUnder, typesPut, typesText, type Tasks } from '../client/tasks.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { configText, type AgentConfig, type ProjectId } from '../protocol.ts'
import { loadout, ModelMenu } from './models.tsx'
import { AutoField, Err, Mark, Row, Sec, useSave } from './settings-kit.tsx'
import { List, ListRow } from './ui/list.tsx'
import { IconButton, Switch } from './ui/ui.tsx'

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
  return (
    <Sec
      id="tasks"
      title={t('task.title')}
      note={t('task.note')}
      head={
        <>
          <span className="meta">{t('settings.experimental')}</span>
          <span className="grow" />
          <Mark s={s} />
        </>
      }
    >
      <Err e={s.err} />
      <fieldset
        className="spawn-ctl"
        disabled={off || s.busy}
      >
        {entries.length > 0 && (
          <List
            label={t('task.title')}
            cols="minmax(130px, 1fr) minmax(160px, 1.5fr) minmax(90px, 0.8fr)"
            head={[t('task.add'), t('task.models'), t('task.write')]}
            open={open ?? undefined}
            setOpen={(x) => setOpen(x ?? null)}
          >
            {entries.map(([k, r]) => {
              const models = r.models ?? [],
                label = taskName(k)
              return (
                <ListRow
                  key={k}
                  id={k}
                  name={label}
                  cells={[
                    <span
                      key="name"
                      className="trunc"
                    >
                      {label}
                    </span>,
                    <span
                      key="models"
                      className="meta trunc"
                    >
                      {models.length ? models.map(configName).join(' → ') : t('spawn.agentsAll')}
                    </span>,
                    <span
                      key="flags"
                      className="meta"
                    >
                      {[r.write && t('task.write'), r.other && t('task.other')].filter(Boolean).join(' · ') || '—'}
                    </span>,
                  ]}
                  body={
                    <>
                      <Row
                        id={`task-when-${k}`}
                        title={t('task.when')}
                      >
                        <AutoField
                          label=""
                          aria-label={`${label}: ${t('task.when')}`}
                          name={`task-when-${k}`}
                          value={r.when ?? ''}
                          save={(x) => put(k, { when: x || null })}
                        />
                      </Row>
                      <Row
                        id={`task-types-${k}`}
                        title={t('task.types')}
                        desc={t('task.typesHint')}
                      >
                        <AutoField
                          label=""
                          aria-label={`${label}: ${t('task.types')}`}
                          title={t('task.typesHint')}
                          name={`task-types-${k}`}
                          value={typesText(r)}
                          save={(x) => ((p) => (p ? put(k, p) : Promise.resolve(true)))(typesPut(x, under[k], own[k]))}
                        />
                      </Row>
                      <Row
                        id={`task-models-${k}`}
                        title={t('task.models')}
                      >
                        <span className="spawn-agents">
                          {!models.length && <span className="dim">{t('spawn.agentsAll')}</span>}
                          {models.map((c, i) => (
                            <span
                              key={`${i}:${configText(c)}`}
                              className="task-model"
                            >
                              {menu(c, (x) => void put(k, { models: models.map((y, j) => (j === i ? x : y)) }), label)}
                              <IconButton
                                icon="trash"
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
                        </span>
                      </Row>
                      {(['other', 'write'] as const).map((f) => (
                        <Row
                          key={f}
                          id={`task-${f}-${k}`}
                          title={t(`task.${f}`)}
                        >
                          <Switch
                            name={`task-${f}-${k}`}
                            aria-label={`${label}: ${t(`task.${f}`)}`}
                            checked={!!r[f]}
                            onChange={(e) => void put(k, { [f]: e.target.checked })}
                          />
                        </Row>
                      ))}
                      {Object.hasOwn(own, k) && (
                        <div className="ls-acts">
                          <span className="grow" />
                          <button
                            type="button"
                            className="btn ghost sm"
                            aria-label={`${label}: ${t(Object.hasOwn(under, k) ? 'task.reset' : 'task.delete')}`}
                            onClick={() => void put(k, null)}
                          >
                            {Object.hasOwn(under, k) ? t('task.reset') : t('task.delete')}
                          </button>
                        </div>
                      )}
                    </>
                  }
                />
              )
            })}
          </List>
        )}
        <div className="task-add">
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
    </Sec>
  )
}

/** @jsxImportSource react */
// Settings › a project's Factory and Views sections: the line's settings and the project's views, as drafts.
import { useState } from 'react'

import { t } from '../i18n/index.ts'
import {
  FACTORY_DEFAULTS,
  type AgentKind,
  type FactorySettings,
  type ProjectSettings,
  type ViewSettings,
} from '../protocol.ts'
import { Sec, Field } from './settings-kit.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton, Seg } from './ui/menu.tsx'
import { Switch } from './ui/ui.tsx'

// The factory line's settings, in the local layer. On, every number is written (an empty table would be pruned away,
// and the line with it); off writes none. locked: the trusted project file has [factory], which a local delete can't
// override; values set here still win over the file's.
type Fac = typeof FACTORY_DEFAULTS & { agent: string; model: string; tracker: boolean }

export const facOf = (eff?: FactorySettings): Fac => ({
  ...FACTORY_DEFAULTS,
  agent: '',
  model: '',
  tracker: true,
  ...eff,
})

// The draft's factory table: turned on here, all of it; already on, only what changed goes over the local values
// (the rest may be the file's).
export function factoryNext(
  cur: ProjectSettings,
  eff: FactorySettings | undefined,
  on: boolean,
  fac: Fac,
): FactorySettings | undefined {
  if (!on) return undefined
  if (!eff) return fac as FactorySettings
  const was = facOf(eff)
  return { ...cur.factory, ...Object.fromEntries(Object.entries(fac).filter(([k, v]) => v !== was[k as keyof Fac])) }
}

const LIMITS = ['maxTurns', 'maxUsd', 'stallTurns', 'retries', 'heldDays'] as const

export function FactorySec({
  on,
  setOn,
  fac,
  setFac,
  locked,
}: {
  on: boolean
  setOn: (on: boolean) => void
  fac: Fac
  setFac: (f: Fac) => void
  locked: boolean
}) {
  const num = (k: Exclude<keyof typeof FACTORY_DEFAULTS, 'weekUsd'>, min: number) => (
    <label
      key={k}
      className="field"
    >
      <span>{t(`settings.project.factory.${k}`)}</span>
      <input
        name={`factory-${k}`}
        type="number"
        min={min}
        step={k === 'maxUsd' ? 0.5 : 1}
        value={fac[k]}
        onChange={(e) => e.target.valueAsNumber >= min && setFac({ ...fac, [k]: e.target.valueAsNumber })}
      />
      <small className="dim">{t(`settings.project.factory.${k}Hint`)}</small>
    </label>
  )
  return (
    <Sec
      id="factory"
      title={t('settings.sec.factory')}
      note={locked ? t('settings.project.factory.fromFile') : undefined}
      head={
        <>
          <span className="grow" />
          <Switch
            name="factory"
            aria-label={t('settings.project.factory.on')}
            title={t('settings.project.factory.on')}
            checked={on}
            disabled={locked}
            onChange={(e) => setOn(e.target.checked)}
          />
        </>
      }
    >
      {!on ? (
        <small className="dim">{t('settings.project.factory.offHint')}</small>
      ) : (
        <>
          <div className="fac-group">{t('settings.project.factory.line')}</div>
          {num('wip', 1)}
          <label className="field">
            <span>{t('settings.project.factory.tracker')}</span>
            <Switch
              name="factory-tracker"
              checked={fac.tracker}
              onChange={(e) => setFac({ ...fac, tracker: e.target.checked })}
            />
            <small className="dim">{t('settings.project.factory.trackerHint')}</small>
          </label>
          <div className="fac-group">{t('settings.project.factory.limits')}</div>
          {LIMITS.map((k) => num(k, k === 'maxUsd' || k === 'retries' ? 0 : 1))}
          <div className="fac-group">{t('settings.project.factory.builder')}</div>
          <div className="field">
            <span>{t('settings.project.factory.agent')}</span>
            <Seg
              name="factory-agent"
              value={fac.agent || 'claude'}
              onChange={(agent) => setFac({ ...fac, agent })}
              options={(['claude', 'codex'] as const).map((a) => ({ value: a, label: a }))}
            />
          </div>
          <Field
            label={t('settings.project.factory.model')}
            value={fac.model}
            set={(model) => setFac({ ...fac, model })}
            name="factory-model"
            className="mono"
            placeholder={t('common.default')}
            hint={t('settings.project.factory.modelHint')}
          />
        </>
      )}
    </Sec>
  )
}

// Views (ViewSettings) in the local layer, a draft row each; the trusted file's shown read only (a local one of the
// same name merges over it, as every local setting does, and is listed as local). Presets only fill the fields.
type ViewDraft = {
  name: string
  at: ('gate' | 'accept')[]
  agent: string
  model: string
  keep: string
  serve: string
  prompt: string
}

export const viewDraft = (name: string, v: ViewSettings): ViewDraft => ({
  name,
  at: v.at ?? [],
  agent: v.agent ?? '',
  model: v.model ?? '',
  keep: v.keep ?? '',
  serve: v.serve ?? '',
  prompt: v.prompt ?? '',
})

export const VIEW_PRESETS = {
  floorplan: {
    at: ['gate', 'accept'],
    agent: 'claude',
    model: '',
    keep: 'floorplan',
    serve: 'node floorplan/serve.mjs --port $PORT --no-open --idle-exit 120',
    prompt:
      'Run /floorplan:floorplan --refresh in this directory (a full map if none exists).\n{stage}-specific: gate: write floorplan/recent-work.json with the cards this ticket will touch, planned.\naccept: mark recent work from {range}. Ticket: {ticket}',
  },
  graphify: {
    at: ['accept'],
    agent: 'claude',
    model: '',
    keep: 'graphify-out',
    serve: 'python3 -m http.server $PORT -d graphify-out',
    prompt: 'Run /graphify . --update.\nStage: {stage}. Ticket: {ticket}. Changes: {range}.',
  },
  static: {
    at: [],
    agent: 'claude',
    model: '',
    keep: '',
    serve: 'python3 -m http.server $PORT -d view',
    prompt: 'Write a static HTML page to view/index.html that shows {ticket}. Stage: {stage}. Changes: {range}.',
  },
  empty: { at: [], agent: '', model: '', keep: '', serve: '', prompt: '' },
} satisfies Record<string, Omit<ViewDraft, 'name'>>

export const viewsNext = (vs: ViewDraft[]): Record<string, ViewSettings> | undefined =>
  vs.length
    ? Object.fromEntries(
        vs
          .filter((v) => v.name.trim())
          .map((v) => [
            v.name.trim(),
            {
              ...(v.at.length && { at: v.at }),
              ...(v.agent && { agent: v.agent as AgentKind }),
              model: v.model,
              keep: v.keep,
              serve: v.serve,
              prompt: v.prompt,
            },
          ]),
      )
    : undefined

export const viewsBad = (vs: ViewDraft[]) =>
  vs.some((v) => !v.serve.includes('$PORT')) ? t('settings.views.serveBad') : undefined

export function ViewsSec({
  views,
  set,
  file,
  build,
}: {
  views: ViewDraft[]
  set: (v: ViewDraft[]) => void
  file: [string, ViewSettings][]
  build?: (name: string) => void
}) {
  const [sel, setSel] = useState<number | null>(null)
  const edit = (p: Partial<ViewDraft>) => set(views.map((v, n) => (n === sel ? { ...v, ...p } : v)))
  const add = (k: keyof typeof VIEW_PRESETS) => {
    const base = k === 'empty' ? 'view' : k,
      taken = [...file.map(([n]) => n), ...views.map((v) => v.name)]
    let name = base
    for (let n = 2; taken.includes(name); n++) name = `${base}-${n}`
    set([...views, { name, ...VIEW_PRESETS[k], at: [...VIEW_PRESETS[k].at] as ViewDraft['at'] }])
    setSel(views.length)
  }
  const tags = (at: ViewDraft['at']) =>
    (at.length ? at : ['manual' as const]).map((a) => (
      <span
        key={a}
        className="fac-kind"
      >
        {t(`settings.views.${a}`)}
      </span>
    ))
  const v = sel === null ? undefined : views[sel]
  return (
    <Sec
      id="views"
      title={t('settings.sec.views')}
      head={
        <>
          <span className="grow" />
          <MenuButton
            className="sm"
            items={() => [
              ...(['floorplan', 'graphify', 'static'] as const).map((k) => ({
                label: k === 'static' ? 'static HTML' : k,
                hint: t(`settings.views.preset.${k}`),
                act: () => add(k),
              })),
              null,
              { label: t('settings.views.preset.empty'), act: () => add('empty') },
            ]}
          >
            <Icon
              name="plus"
              size={12}
            />{' '}
            {t('settings.views.add')} ▾
          </MenuButton>
        </>
      }
    >
      <small className="dim">
        {t('settings.views.intro')} {t('settings.views.presetHint')}
      </small>
      {file.map(([name, x]) => (
        <div
          key={name}
          className="view-row"
          data-view={name}
        >
          <b className="mono">{name}</b>
          {tags(x.at ?? [])}
          <span className="grow" />
          <span className="dim small">{t('settings.views.fromFile')}</span>
        </div>
      ))}
      {views.map((x, i) => (
        <div
          key={i}
          className={`view-row${sel === i ? ' open' : ''}`}
          data-view={x.name}
        >
          <button
            type="button"
            className="link mono"
            aria-expanded={sel === i}
            onClick={() => setSel(sel === i ? null : i)}
          >
            <b>{x.name || '…'}</b>
          </button>
          {tags(x.at)}
          <span className="grow" />
          <button
            type="button"
            className="sm"
            onClick={() => (set(views.filter((_, n) => n !== i)), setSel(null))}
          >
            {t('common.remove')}
          </button>
        </div>
      ))}
      {v && (
        <div className="view-edit">
          <Field
            label={t('settings.views.name')}
            value={v.name}
            set={(name) => edit({ name: name.toLowerCase().replace(/[^a-z0-9-]/g, '') })}
            name="view-name"
            className="mono"
          />
          <div className="field">
            <span>{t('settings.views.when')}</span>
            <div>
              {(['gate', 'accept'] as const).map((a) => (
                <label
                  key={a}
                  className="check"
                >
                  <input
                    type="checkbox"
                    name={`view-at-${a}`}
                    checked={v.at.includes(a)}
                    onChange={(e) =>
                      edit({ at: e.target.checked ? [...v.at.filter((x) => x !== a), a] : v.at.filter((x) => x !== a) })
                    }
                  />{' '}
                  {t(a === 'gate' ? 'settings.views.atGate' : 'settings.views.atAccept')}
                </label>
              ))}
            </div>
            <small className="dim">{t('settings.views.whenHint')}</small>
          </div>
          <div className="field">
            <span>{t('settings.views.agent')}</span>
            <Seg
              name="view-agent"
              value={v.agent || 'claude'}
              onChange={(agent) => edit({ agent })}
              options={(['claude', 'codex'] as const).map((a) => ({ value: a, label: a }))}
            />
          </div>
          <Field
            label={t('settings.views.model')}
            value={v.model}
            set={(model) => edit({ model })}
            name="view-model"
            className="mono"
            placeholder={t('common.default')}
          />
          <Field
            label={t('settings.views.keep')}
            value={v.keep}
            set={(keep) => edit({ keep })}
            name="view-keep"
            className="mono"
            hint={t('settings.views.keepHint')}
          />
          <Field
            label={t('settings.views.serve')}
            value={v.serve}
            set={(serve) => edit({ serve })}
            name="view-serve"
            className="mono"
            hint={t('settings.views.serveHint')}
          />
          {!v.serve.includes('$PORT') && (
            <div
              className="err small"
              role="alert"
            >
              {t('settings.views.serveBad')}
            </div>
          )}
          <Field
            label={t('settings.views.prompt')}
            area
            value={v.prompt}
            set={(prompt) => edit({ prompt })}
            hint={t('settings.views.promptHint')}
          />
          <div className="row-actions">
            <button
              type="button"
              className="sm"
              disabled={!build}
              title={t('settings.views.buildTip')}
              onClick={() => build?.(v.name)}
            >
              {t('settings.views.build')}
            </button>
          </div>
        </div>
      )}
    </Sec>
  )
}

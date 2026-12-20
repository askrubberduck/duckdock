/** @jsxImportSource react */
// Settings › a project's Views section: the project's views, as drafts.
import { useState, type ReactNode } from 'react'

import { AGENT_NAME } from '../client/look.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind, ViewSettings } from '../protocol.ts'
import { Sec, Field } from './settings-kit.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton, Seg } from './ui/menu.tsx'

// Views (ViewSettings) in the local layer, a draft row each; the trusted file's shown read only (a local one of the
// same name merges over it, as every local setting does, and is listed as local). Presets only fill the fields.
type ViewDraft = {
  name: string
  at: ('gate' | 'accept')[]
  atEmpty?: boolean // saved as [], over a lower layer's: kept while no stage is picked
  agent: string
  model: string
  keep: string
  serve: string
  prompt: string
}

export const viewDraft = (name: string, v: ViewSettings): ViewDraft => ({
  name,
  at: v.at ?? [],
  atEmpty: v.at?.length === 0,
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
        vs.map((v) => [
          v.name,
          {
            ...((v.at.length || v.atEmpty) && { at: v.at }),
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
  vs.some((v) => !v.serve.includes('$PORT'))
    ? t('settings.views.serveBad')
    : vs.some((v, i) => !v.name || vs.findIndex((x) => x.name === v.name) < i)
      ? t('settings.views.nameBad')
      : undefined

export function ViewsSec({
  views,
  set,
  file,
  build,
  src,
}: {
  views: ViewDraft[]
  set: (v: ViewDraft[]) => void
  file: [string, ViewSettings][]
  build?: (name: string) => void
  src: (name: string, own?: boolean) => ReactNode // a view's source chip; own: a row of the layer's draft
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
        className="badge"
      >
        {t(`settings.views.${a}`)}
      </span>
    ))
  const v = sel === null ? undefined : views[sel]
  return (
    <Sec
      id="views"
      title={
        <span title={`${t('settings.views.intro')} ${t('settings.views.presetHint')}`}>{t('settings.sec.views')}</span>
      }
      head={
        <>
          <span className="grow" />
          <MenuButton
            className="btn sm"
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
            {t('settings.views.add')}
          </MenuButton>
        </>
      }
    >
      {!!file.length && <small className="muted">{t('settings.views.readOnly')}</small>}
      {file.map(([name, x]) => (
        <div
          key={name}
          className="view-row"
          data-view={name}
        >
          <b className="mono">{name}</b>
          {tags(x.at ?? [])}
          <span className="grow" />
          {src(name)}
        </div>
      ))}
      {views.map((x, i) => (
        <div
          key={i}
          className={`view-row${sel === i ? ' open' : ''}`}
          data-view={x.name}
        >
          <b className="mono">{x.name || '…'}</b>
          {tags(x.at)}
          <span className="grow" />
          {src(x.name, true)}
          <button
            type="button"
            className="btn sm ghost"
            aria-expanded={sel === i}
            onClick={() => setSel(sel === i ? null : i)}
          >
            {t('archive.own')}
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
                    className="cb"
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
            <small className="muted">{t('settings.views.whenHint')}</small>
          </div>
          <div className="field">
            <span>{t('settings.views.agent')}</span>
            <Seg
              name="view-agent"
              value={v.agent || 'claude'}
              onChange={(agent) => edit({ agent })}
              options={(['claude', 'codex'] as const).map((a) => ({ value: a, label: AGENT_NAME[a] }))}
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
              className="err"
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
          <div className="hrow gap-2">
            <button
              type="button"
              className="btn sm"
              disabled={!build}
              title={t('settings.views.buildTip')}
              onClick={() => build?.(v.name)}
            >
              {t('settings.views.build')}
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => (set(views.filter((_, n) => n !== sel)), setSel(null))}
            >
              {t('common.remove')}
            </button>
          </div>
        </div>
      )}
    </Sec>
  )
}

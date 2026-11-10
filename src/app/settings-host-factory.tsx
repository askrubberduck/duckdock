/** @jsxImportSource react */
// Settings › a host › Factory: each factory key a row (FACTORY_KEYS) with the host's value, the picked project's and the
// layer the effective one comes from (settings.get's from); then the reviewer pool and the roles. Every edit writes one
// merge patch at once: the project column to the local layer (settings.setLocal), the host column to the host's; ↺ writes
// null. A value the trusted project file sets is the file's to change. "host only" drops the project column.
import { useState, useSyncExternalStore } from 'react'

import {
  builderAgent,
  builderModel,
  decisionLabel,
  decisionOf,
  decisionPatch,
  effortOff,
  entryOn,
  FACTORY_GROUPS,
  FACTORY_KEYS,
  type FacKey,
  type From,
  hostShown,
  modelPatch,
  moved,
  patchAt,
  poolOf,
  poolPatch,
  rolePatch,
  rolesOf,
  rowOf,
  shown,
  valueOf,
} from '../client/factory-keys.ts'
import { fmtTime, providerOut } from '../client/look.ts'
import { decisionModels, effortsOf, nextEffort } from '../client/models.ts'
import { getVersion, subscribe } from '../client/store.ts'
import type { Client, HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import {
  AGENTS,
  FACTORY_REVIEWERS,
  type AgentKind,
  type ProjectId,
  type ReviewerEntry,
  reviewerText,
} from '../protocol.ts'
import { load, loadout, ModelField, peek } from './models.tsx'
import { navProjects } from './prefs.ts'
import { Err, Mark, Sec, remember, useLoad, useSave } from './settings-kit.tsx'
import { Chip } from './ui/menu.tsx'
import { IconButton, Switch } from './ui/ui.tsx'

type Layer = 'host' | 'local'

const chip = (f: From, struck = false) => (
  <span
    key={`${f}${struck}`}
    className={`src ${f}${struck ? ' struck' : ''}`}
    title={t(`factorySettings.fromTip.${f}`)}
  >
    {t(`factorySettings.from.${f}`)}
  </span>
)
const rowId = (k: FacKey) => (k.scope ? `${k.path}@${k.scope}` : k.path)

// init: the project picked when the page opens (a project page's Factory button, the Factory screen's set-up).
export function FactoryPage({ client, h, init }: { client: Pick<Client, 'call'>; h: HostState; init?: string }) {
  useSyncExternalStore(subscribe, getVersion) // the model listings the effort cells read
  const host = h.name,
    projects = navProjects(h)
  const [pid, setPid] = useState<ProjectId | ''>(() => projects.find((p) => p.id === init)?.id ?? projects[0]?.id ?? '')
  const proj = projects.find((p) => p.id === pid)
  const [v, err, reload] = useLoad(
    () => remember(`${host}/factory/${pid}`, client.call(host, 'settings.get', pid ? { project: pid } : {})),
    [host, pid, h.connected, proj?.trustColor],
    [host, pid],
  )
  const [list, , reloadList] = useLoad(
    () => remember(`${host}/factory.list`, client.call(host, 'factory.list', {})),
    [host, h.connected],
  )
  const s = useSave()
  const [bad, setBad] = useState('')
  const [add, setAdd] = useState<{ agent: AgentKind; model: string }>({ agent: 'claude', model: '' })
  const [role, setRole] = useState({ name: '', model: '', brief: '' })
  const write = (layer: Layer, patch: unknown) => {
    setBad('')
    return s.go(() => {
      const p: Promise<unknown> =
        layer === 'local' && pid
          ? client.call(host, 'settings.setLocal', { project: pid, patch })
          : client.call(host, 'settings.setHost', { patch })
      return p.then(reload)
    })
  }
  const edited: Layer = pid ? 'local' : 'host'
  const providers = list?.providers ?? []
  const model = (
    agent: AgentKind,
    value: string,
    set: (m: string) => void,
    label: string,
    blank = t('common.default'),
  ) => (
    <ModelField
      call={client.call}
      host={host}
      project={pid || undefined}
      {...{ agent, value, set, label, blank }}
    />
  )
  const listed = (agent: AgentKind) => (
    load(client.call, host, agent, pid || undefined),
    peek(host, agent, pid || undefined)?.models ?? []
  )
  // A chip that cycles the model's listed efforts ('' unsets it), off while the listing loads; a model it does not list
  // takes a typed effort.
  const effort = (
    agent: AgentKind,
    m: string,
    value: string,
    set: (e: string) => void,
    label: string,
    blank: string,
  ) => {
    const models = listed(agent),
      efforts = effortsOf(models, m)
    if (models.length && !efforts) {
      const commit = (text: string) => text.trim() !== value && set(text.trim())
      return (
        <input
          key={value}
          aria-label={label}
          className={`fac-in mono${value ? '' : ' inh'}`}
          defaultValue={value}
          placeholder={blank}
          spellCheck={false}
          onBlur={(e) => commit(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && commit(e.currentTarget.value)}
        />
      )
    }
    return (
      <button
        type="button"
        className={`chip${value ? '' : ' inh'}`}
        title={label}
        aria-label={label}
        disabled={!efforts}
        onClick={() => efforts && set(nextEffort(efforts, value))}
      >
        <span className="chip-val">{value || blank}</span> ↻
      </button>
    )
  }
  const resume = (key: string) => s.go(() => client.call(host, 'factory.providerResume', { key }).then(reloadList))

  // One key's editor in a layer: own is that layer's value (undefined: unset), inh what shows through it.
  const editor = (k: FacKey, layer: Layer, own: unknown, inh: unknown) => {
    const set = (x: unknown) => void write(layer, patchAt(k.path, x))
    const aria = `${k.path} · ${t(layer === 'host' ? 'factorySettings.from.host' : 'factorySettings.project')}`
    if (k.kind === 'bool')
      return (
        <>
          <Switch
            aria-label={aria}
            checked={!!(own ?? inh)}
            onChange={(e) => set(e.target.checked)}
          />
          {own === undefined && <span className="ovr">{t('factorySettings.inherits')}</span>}
        </>
      )
    if (k.kind === 'decision') {
      const cur = decisionOf(own ?? inh)
      return (
        <>
          <Chip
            title={aria}
            value={cur}
            options={decisionModels(loadout(), cur, v!.host.typesafe?.model)}
            onChange={(m) => void write(layer, decisionPatch(k, layer === 'host', m))}
          />
          {own === undefined && <span className="ovr">{t('factorySettings.inherits')}</span>}
        </>
      )
    }
    if (k.path === 'model') {
      const agent = builderAgent(v!, layer === 'host')
      return model(
        agent,
        shown(own),
        (m) => void write(layer, modelPatch(v!, layer === 'host', m, listed(agent))),
        aria,
        `${t('factorySettings.inherits')} · ${shown(inh) || t('common.default')}`,
      )
    }
    if (k.path === 'effort')
      return effort(
        builderAgent(v!, layer === 'host'),
        builderModel(v!, layer === 'host'),
        shown(own),
        (e) => set(e || null),
        aria,
        `${t('factorySettings.inherits')} · ${shown(inh) || t('common.default')}`,
      )
    if (k.kind === 'pick')
      return (
        <select
          aria-label={aria}
          className={`fac-in${own === undefined ? ' inh' : ''}`}
          value={shown(own)}
          onChange={(e) => set(e.target.value || null)}
        >
          <option value="">{`${t('factorySettings.inherits')} · ${shown(inh)}`}</option>
          {k.picks?.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      )
    const commit = (text: string) => {
      const x = text.trim()
      if (x === shown(own)) return
      if (!x) return set(null)
      const val = valueOf(k, x)
      if (val === undefined) return setBad(t('factorySettings.bad', { key: k.path }))
      set(val)
    }
    return (
      <input
        key={shown(own)}
        aria-label={aria}
        className={`fac-in mono${own === undefined ? ' inh' : ''}`}
        defaultValue={shown(own)}
        placeholder={shown(inh)}
        spellCheck={false}
        onBlur={(e) => commit(e.currentTarget.value)}
        onKeyDown={(e) => e.key === 'Enter' && commit(e.currentTarget.value)}
      />
    )
  }

  const keyRow = (k: FacKey) => {
    const r = rowOf(v!, k)
    const from: From = pid ? r.from : r.host === undefined ? 'default' : 'host'
    const fromFile = pid && r.from === 'file'
    // the shown column's effort its builder model lacks: its chat would be refused
    const off = k.path === 'effort' && effortOff(v!, !pid, listed)
    const val = (x: unknown) => (k.kind === 'decision' ? decisionLabel(x, v!.host.typesafe?.model) : shown(x))
    return (
      <tr
        key={rowId(k)}
        data-row={rowId(k)}
        data-from={from}
      >
        <td className="key">
          {k.path}
          <span className="d">{t(`factorySettings.key.${k.label}`, k.vars)}</span>
          {off && <span className="st out">{t('factorySettings.effortOff', { effort: off })}</span>}
        </td>
        <td>
          {k.scope !== 'project' && (
            <>
              {editor(k, 'host', r.host, hostShown(r, k))}
              {r.host !== undefined && (
                <button
                  type="button"
                  className="ghost sm"
                  title={t('factorySettings.clearHost')}
                  aria-label={t('factorySettings.clearHost')}
                  onClick={() => void write('host', patchAt(k.path, null))}
                >
                  ↺
                </button>
              )}
            </>
          )}
        </td>
        {pid && (
          <td>
            {k.scope === 'host' ? null : fromFile ? (
              <span className="fileval mono">
                {val(r.file)}
                <span className="ovr">{t('factorySettings.inFile')}</span>
              </span>
            ) : (
              <>
                {editor(k, 'local', r.local, r.from === 'local' ? undefined : r.eff)}
                {r.struck && r.from !== 'local' && (
                  <span className="ovr">
                    {t('factorySettings.inFileIgnored')}: {val(r.file)}
                  </span>
                )}
              </>
            )}
          </td>
        )}
        <td>
          {chip(from)}
          {pid && r.struck && chip('file', true)}
        </td>
        <td>
          {fromFile ? (
            <span className="dim small">{t('factorySettings.editFile')}</span>
          ) : (
            pid
            && r.from === 'local' && (
              <button
                type="button"
                className="sm"
                title={t('factorySettings.resetTip')}
                onClick={() => void write('local', patchAt(k.path, null))}
              >
                {t('factorySettings.reset')}
              </button>
            )
          )}
        </td>
      </tr>
    )
  }

  const head = (
    <thead>
      <tr>
        <th>{t('factorySettings.col.key')}</th>
        <th>{t('factorySettings.col.host', { host })}</th>
        {pid && <th>{t('factorySettings.col.project', { project: proj?.name ?? pid })}</th>}
        <th>{t('factorySettings.col.from')}</th>
        <th />
      </tr>
    </thead>
  )

  // The reviewer pool: one list per layer; a change writes the whole list to the edited layer.
  const pool = v && poolOf(v)
  const poolFrom: From = pid ? (pool?.from ?? 'default') : pool?.host ? 'host' : 'default'
  const setPool = (xs: ReviewerEntry[]) => void write(edited, poolPatch(xs))
  const resumeBtn = (key: string) => (
    <button
      type="button"
      className="sm"
      onClick={() => void resume(key)}
    >
      {t('factory.providerResume')}
    </button>
  )
  const poolRow = (e: ReviewerEntry, i: number, xs: ReviewerEntry[]) => {
    const outs = providers.filter((p) => p.agent === e.agent)
    // its key leaves the effort out: a cycle keeps the row (and its focus)
    return (
      <tr
        key={`${i}:${e.agent}:${e.model ?? ''}`}
        data-entry={reviewerText(e)}
      >
        <td className="mono">{i + 1}</td>
        <td>
          {model(
            e.agent,
            e.model ?? '',
            (m) => setPool(xs.map((x, j) => (j === i ? entryOn(e, m, listed(e.agent)) : x))),
            `${i + 1} · ${t('factorySettings.pool.model')}`,
          )}
          {effort(
            e.agent,
            e.model ?? '',
            e.effort ?? '',
            (x) => {
              const { effort: _, ...rest } = e
              setPool(xs.map((y, j) => (j === i ? { ...rest, ...(x && { effort: x }) } : y)))
            },
            `${i + 1} · ${t('factorySettings.pool.effort')}`,
            t('common.default'),
          )}
        </td>
        <td>
          <Switch
            aria-label={`${reviewerText(e)} ${t('factorySettings.pool.on')}`}
            checked={!e.off}
            onChange={(ev) => {
              const { off: _, ...rest } = e
              setPool(xs.map((x, j) => (j === i ? (ev.target.checked ? rest : { ...rest, off: true }) : x)))
            }}
          />
        </td>
        <td>
          {e.off ? (
            <span className="st">{t('factorySettings.pool.off')}</span>
          ) : outs.length ? (
            outs.map((p) => (
              <span
                key={p.key}
                className="st out"
                data-provider={p.key}
              >
                {t('factorySettings.pool.out', { time: fmtTime(p.until) })} {resumeBtn(p.key)}
              </span>
            ))
          ) : (
            <span className="st ok">{t('factorySettings.pool.ok')}</span>
          )}
        </td>
        <td className="dim small">{t(i ? 'factorySettings.pool.next' : 'factorySettings.pool.first')}</td>
        <td className="pool-acts">
          <IconButton
            icon="arrowUp"
            label={t('factorySettings.pool.up')}
            disabled={!i}
            onClick={() => setPool(moved(xs, i, -1))}
          />
          <IconButton
            icon="arrowDown"
            label={t('factorySettings.pool.down')}
            disabled={i === xs.length - 1}
            onClick={() => setPool(moved(xs, i, 1))}
          />
          <IconButton
            icon="x"
            label={t('factorySettings.pool.remove')}
            onClick={() => setPool(xs.filter((_, j) => j !== i))}
          />
        </td>
      </tr>
    )
  }

  // A role's cell in a layer: its own model and brief, editable; a project's over another layer's starts from that one.
  const roles = v ? rolesOf(v) : []
  const roleCell = (r: (typeof roles)[number], layer: Layer) => {
    const own = r[layer],
      inh = layer === 'local' ? (r.file ?? r.host) : undefined
    if (layer === 'host' && !own) return <span className="dim">—</span>
    if (layer === 'local' && !own && r.from === 'file')
      return (
        <span className="fileval">
          <span className="mono">{r.file?.model}</span>
          <span className="ovr">{t('factorySettings.inFile')}</span>
        </span>
      )
    const commit = (f: 'model' | 'brief', text: string) => {
      const x = text.trim()
      if (x === (own?.[f] ?? '')) return
      if (f === 'model' && !x) return own && void write(layer, { roles: { [r.name]: { model: null } } })
      const base = own ?? inh
      void write(layer, rolePatch(r.name, f === 'model' ? { ...base, model: x } : { ...base, brief: x }))
    }
    const lay = t(layer === 'host' ? 'factorySettings.from.host' : 'factorySettings.project')
    return (
      <span className="role-cell">
        {model(
          'claude',
          own?.model ?? '',
          (m) => commit('model', m),
          `${r.name} · ${t('factorySettings.role.model')} · ${lay}`,
          inh?.model ?? t('common.default'),
        )}
        <input
          key={`brief:${own?.brief ?? ''}`}
          className={`fac-in brief${own ? '' : ' inh'}`}
          aria-label={`${r.name} · ${t('factorySettings.role.brief')} · ${lay}`}
          defaultValue={own?.brief ?? ''}
          placeholder={inh?.brief ?? t('factorySettings.role.brief')}
          onBlur={(e) => commit('brief', e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && commit('brief', e.currentTarget.value)}
        />
        {own && (
          <IconButton
            icon="x"
            label={t('factorySettings.role.remove')}
            onClick={() => void write(layer, rolePatch(r.name, null))}
          />
        )}
      </span>
    )
  }

  const untrusted = !!v?.file && !(v.trust?.state === 'trusted' && proj?.trustMode !== 'unsafe')

  return (
    <>
      <div className="row-actions fac-pick">
        <b>{t('factorySettings.project')}</b>
        <select
          name="factory-project"
          aria-label={t('factorySettings.project')}
          value={pid}
          onChange={(e) => (setBad(''), setPid(projects.find((p) => p.id === e.target.value)?.id ?? ''))}
        >
          {projects.map((p) => (
            <option
              key={p.id}
              value={p.id}
            >
              {p.name}
            </option>
          ))}
          <option value="">{t('factorySettings.hostOnly')}</option>
        </select>
        <span className="grow" />
        <Mark s={s} />
      </div>
      <div className="fac-legend dim small">
        {(['default', 'host', 'file', 'local'] as const).map((f) => chip(f))}
        {pid && <span>{t('factorySettings.legend')}</span>}
      </div>
      {!h.connected && <div className="banner warn">{t('factorySettings.offline', { host })}</div>}
      {pid && untrusted && <div className="banner warn">{t('factorySettings.untrusted')}</div>}
      {v?.warning && <div className="banner warn">{v.warning}</div>}
      <Err e={s.err || bad} />
      <Err
        e={err}
        retry={reload}
      />
      {v
        && FACTORY_GROUPS.map((g) => (
          <Sec
            key={g}
            id={`factory-${g}`}
            title={t(`factorySettings.group.${g}`)}
            note={t(`factorySettings.groupHint.${g}`)}
          >
            <table className={`fac-table${pid ? '' : ' host-only'}`}>
              {head}
              <tbody>{FACTORY_KEYS.filter((k) => k.group === g && (pid || k.scope !== 'project')).map(keyRow)}</tbody>
            </table>
          </Sec>
        ))}
      {v && pool && (
        <Sec
          id="factory-pool"
          title={t('factorySettings.group.pool')}
          note={t('factorySettings.groupHint.pool')}
          head={
            <>
              <span className="grow" />
              {chip(poolFrom)}
              {pid && pool.from === 'local' && (
                <button
                  type="button"
                  className="sm"
                  title={t('factorySettings.resetTip')}
                  onClick={() => void write('local', poolPatch(null))}
                >
                  {t('factorySettings.reset')}
                </button>
              )}
            </>
          }
        >
          {pid && pool.from === 'local' && (
            <small className="dim">
              {t('factorySettings.pool.hostList', {
                list: (pool.host ?? FACTORY_REVIEWERS).map(reviewerText).join(', '),
              })}
            </small>
          )}
          <table className="fac-table pool">
            <thead>
              <tr>
                <th>#</th>
                <th>{t('factorySettings.pool.agent')}</th>
                <th>{t('factorySettings.pool.on')}</th>
                <th>{t('factorySettings.pool.now')}</th>
                <th />
                <th />
              </tr>
            </thead>
            <tbody>
              {pool.list.map((e, i) => poolRow(e, i, pool.list))}
              {providers
                .filter((p) => !pool.list.some((e) => e.agent === p.agent))
                .map((p) => (
                  <tr
                    key={p.key}
                    data-provider={p.key}
                  >
                    <td />
                    <td
                      className="mono"
                      colSpan={3}
                    >
                      {providerOut(p).text} {resumeBtn(p.key)}
                    </td>
                    <td />
                    <td />
                  </tr>
                ))}
            </tbody>
          </table>
          <div className="row-actions">
            <select
              aria-label={t('factorySettings.pool.agent')}
              value={add.agent}
              onChange={(e) => setAdd({ agent: AGENTS.find((a) => a === e.target.value) ?? 'claude', model: '' })}
            >
              {AGENTS.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
            {model(add.agent, add.model, (m) => setAdd({ ...add, model: m }), t('factorySettings.pool.model'))}
            <button
              type="button"
              className="sm"
              onClick={() =>
                setPool([...pool.list, { agent: add.agent, ...(add.model.trim() && { model: add.model.trim() }) }])
              }
            >
              {t('factorySettings.pool.add')}
            </button>
          </div>
        </Sec>
      )}
      {v && (
        <Sec
          id="factory-roles"
          title={t('factorySettings.group.roles')}
          note={t('factorySettings.groupHint.roles')}
        >
          <table className={`fac-table roles${pid ? '' : ' host-only'}`}>
            {head}
            <tbody>
              {roles
                .filter((r) => pid || r.host)
                .map((r) => {
                  const from: From = pid ? r.from : 'host'
                  return (
                    <tr
                      key={r.name}
                      data-role={r.name}
                    >
                      <td className="key">{r.name}</td>
                      <td>{roleCell(r, 'host')}</td>
                      {pid && <td>{roleCell(r, 'local')}</td>}
                      <td>
                        {chip(from)}
                        {pid && r.file && r.from !== 'file' && chip('file', true)}
                        {pid && r.host && (r.local || r.file) && (
                          <span className="ovr">{t('factorySettings.role.merged')}</span>
                        )}
                      </td>
                      <td>
                        {pid && r.from === 'local' && r.host && (
                          <button
                            type="button"
                            className="sm"
                            title={t('factorySettings.resetTip')}
                            onClick={() => void write('local', rolePatch(r.name, null))}
                          >
                            {t('factorySettings.reset')}
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
            </tbody>
          </table>
          {!roles.length && <small className="dim">{t('factorySettings.role.none')}</small>}
          <div className="row-actions">
            <input
              className="mono"
              value={role.name}
              placeholder={t('factorySettings.role.name')}
              aria-label={t('factorySettings.role.name')}
              onChange={(e) => setRole({ ...role, name: e.target.value.toLowerCase() })}
            />
            {model('claude', role.model, (m) => setRole({ ...role, model: m }), t('factorySettings.role.model'))}
            <input
              className="grow"
              value={role.brief}
              placeholder={t('factorySettings.role.brief')}
              aria-label={t('factorySettings.role.brief')}
              onChange={(e) => setRole({ ...role, brief: e.target.value })}
            />
            <button
              type="button"
              className="sm"
              disabled={!role.name.trim()}
              onClick={() =>
                void write(
                  edited,
                  rolePatch(role.name.trim(), {
                    ...(role.model.trim() && { model: role.model.trim() }),
                    brief: role.brief.trim(),
                  }),
                ).then((ok) => ok && setRole({ name: '', model: '', brief: '' }))
              }
            >
              {t('factorySettings.role.add')}
            </button>
          </div>
        </Sec>
      )}
    </>
  )
}

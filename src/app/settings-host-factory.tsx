/** @jsxImportSource react */
// Settings › Factory: each factory key a row (FACTORY_KEYS) with the edited layer's value, the picked project's and the
// layer the effective one comes from (settings.get's from); then the reviewer pool and the roles. Every edit writes one
// merge patch at once: the project column to the local layer (settings.setLocal), the top column to the host's, or with
// app (All hosts) to the app layer (serve's dock.json, every host's), or on a repository's page to its layer (dock.json's
// repos); ↺ writes null. A value the trusted project file sets is the file's to change. "host only" drops the project
// column; the app layer has none, nor on or the host's wip.
import { useEffect, useId, useState } from 'react'

import {
  configPatch,
  FACTORY_GROUPS,
  FACTORY_KEYS,
  type FacKey,
  type From,
  moved,
  notApplied,
  autoCap,
  autoOf,
  autoPatch,
  type AutoCap,
  type AutoRule,
  nextAutoFrom,
  withCap,
  poolOf,
  poolPatch,
  rolePatch,
  rolesOf,
  rowOf,
  shown,
  shownIn,
  valueOf,
  valueText,
  valueWarn,
  writeKey,
} from '../client/factory-keys.ts'
import { readFactory, useFactoryList } from '../client/factory-reads.ts'
import { groupList, kitSource } from '../client/kit-look.ts'
import { useGroups, useHostGroups } from '../client/kit-reads.ts'
import { fmtTime, providerOut } from '../client/look.ts'
import { configName, configOf, slotOf } from '../client/models.ts'
import { readGroups, readKits, readSettings, usePageRead, useDomainValue } from '../client/scope.ts'
import { hostProjects } from '../client/sidebar.ts'
import { state } from '../client/store.ts'
import type { Client, HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import {
  type AgentConfig,
  type AgentKind,
  type DockSettings,
  type GateConfig,
  type ProjectId,
  type LineModel,
  type LineTask,
  configText,
  FACTORY_AUTO_FROM,
  editableIn,
  mergeLock,
  resetStops,
} from '../protocol.ts'
import { gateMenu as gateMenuOf, ModelMenu } from './models.tsx'
import { Err, Mark, Sec, useSave, useSecRef } from './settings-kit.tsx'
import { Select, Seg } from './ui/menu.tsx'
import { IconButton, Switch } from './ui/ui.tsx'

type Layer = 'app' | 'host' | 'repo' | 'local'

export const chip = (f: From, struck = false) => (
  <span
    key={`${f}${struck}`}
    className={`src ${f}${struck ? ' struck' : ''}`}
    title={t(`factorySettings.fromTip.${f}`)}
  >
    {t(`factorySettings.from.${f}`)}
  </span>
)
// A group's heading in its block, a deep link's target.
const GroupHead = ({ g }: { g: (typeof FACTORY_GROUPS)[number] }) => {
  const ref = useSecRef<HTMLDivElement>(`factory-${g}`)
  return (
    <div
      ref={ref}
      id={`sec-factory-${g}`}
      className="hrow gap-2 items-baseline flex-wrap"
    >
      <b>{t(`factorySettings.group.${g}`)}</b>
      <span className="xs muted">{t(`factorySettings.groupHint.${g}`)}</span>
    </div>
  )
}
const rowId = (k: FacKey) => (k.scope ? `${k.path}@${k.scope}` : k.path)

// init: the project picked when the page opens (a project's Factory tab, the Factory screen's set-up). app: writes
// a patch to the app layer, which the top column then edits (h: the host read for the effective values). copy: a
// project's Factory tab, its copy init alone (no picker); with repo the project column writes the repository's
// layer through it. dock: dock.json, the app layer and the repository's entry shown over the host's copy (a host a push
// missed has the old one).
export function FactoryPage({
  client,
  h,
  init,
  app,
  copy,
  dock,
}: {
  client: Pick<Client, 'call' | 'on'>
  h: HostState
  init?: string
  app?: (patch: unknown) => Promise<unknown>
  copy?: { key: string | null; label: string; repo?: (patch: unknown) => Promise<unknown> }
  dock?: DockSettings
}) {
  const host = h.name,
    projects = hostProjects(h)
  const [picked, setPid] = useState<ProjectId | ''>(
    () => projects.find((p) => p.id === init)?.id ?? projects[0]?.id ?? '',
  )
  const pid = app ? '' : picked,
    top: Layer = app ? 'app' : 'host'
  const proj = projects.find((p) => p.id === pid)
  const {
    v: got,
    err,
    reload,
  } = usePageRead(client.call, host, 'settings', pid ? { project: pid } : {}, proj?.trustColor)
  const v = got && {
    ...got,
    ...(app && dock && { app: dock }),
    ...(copy?.key && dock && { repo: dock.repos?.[copy.key] }),
  }
  const list = useFactoryList(client, host)?.v
  const s = useSave()
  // a field's error, by the field's id: shown under that field
  const [bad, setBad] = useState<Record<string, string>>({})
  const flag = (id: string, e = '') =>
    setBad((b) => {
      if ((b[id] ?? '') === e) return b
      const { [id]: _, ...rest } = b
      return e ? { ...rest, [id]: e } : rest
    })
  const uid = useId()
  const invalid = (id: string) => ({
    'aria-invalid': !!bad[id] || undefined,
    'aria-describedby': bad[id] ? `${uid}${id}` : undefined,
  })
  const errLine = (id: string) =>
    bad[id] && (
      <span
        className="xs err fac-err"
        id={`${uid}${id}`}
      >
        {bad[id]}
      </span>
    )
  // the key row of the last write: its saved mark shows there; any other write's, at the page's top
  const [at, setAt] = useState('')
  const [open, setOpen] = useState('') // copy: the key row with its editors open
  const [adds, setAdds] = useState<Record<LineTask, AgentConfig>>({
    code: { agent: 'claude' },
    review: { agent: 'claude' },
  })
  const [role, setRole] = useState<{ name: string; brief: string; c: AgentConfig }>({
    name: '',
    brief: '',
    c: { agent: 'claude' },
  })
  const put = (layer: Layer, patch: unknown) => {
    const p: Promise<unknown> =
      layer === 'local' && pid
        ? client.call(host, 'settings.setLocal', { project: pid, patch })
        : layer === 'repo' && copy?.repo
          ? copy.repo(patch)
          : layer === 'app' && app
            ? app(patch)
            : client.call(host, 'settings.setHost', { patch })
    return p.then(reload)
  }
  const write = (layer: Layer, patch: unknown, row = '') => (setAt(row), s.go(() => put(layer, patch)))
  const unsafe = proj?.trustMode === 'unsafe'
  const stopsOf = (k: FacKey, layer: Layer) => !!pid && layer === 'local' && resetStops(got!, k.path, unsafe)
  // One key's edit (null: reset) in a layer.
  const save = (k: FacKey, layer: Layer, x: unknown) => {
    const to = { host, project: pid || undefined, k, layer, x, seen: stopsOf(k, layer) }
    setAt(rowId(k))
    flag(`${rowId(k)}:${layer}`)
    void s.go(() => writeKey(client.call, to, v!, (patch) => put(layer, patch), reload))
  }
  const edited: Layer = pid ? (copy?.repo ? 'repo' : 'local') : top
  const providers = list?.providers ?? []
  // One agent pick, as the chat's (ModelMenu): agents limits it (a role's, claude's alone).
  const menu = (c: AgentConfig, set: (c: AgentConfig) => void, note: string, agents?: readonly AgentKind[]) => (
    <ModelMenu
      call={client.call}
      host={host}
      project={pid || undefined}
      value={slotOf(c)}
      set={(x) => set(configOf(x))}
      {...{ note, agents }}
    />
  )
  const gateMenu = (cur: GateConfig | false | undefined, set: (c: GateConfig | null) => void, note: string) =>
    gateMenuOf({
      call: client.call,
      host,
      project: pid || undefined,
      typesafe: v!.host.typesafe?.model,
      cur,
      set,
      note,
    })
  const resume = (key: string) =>
    s.go(() =>
      client
        .call(host, 'factory.providerResume', { key })
        .then(() => void readFactory(client.call, host).catch(() => {})),
    )

  // One key's editor in a layer: own is that layer's value (undefined: unset), inh what shows through it.
  const editor = (k: FacKey, layer: Layer, own: unknown, inh: unknown) => {
    const set = (x: unknown) => save(k, layer, x)
    const aria = `${k.path} · ${t(layer === 'local' ? 'factorySettings.project' : `factorySettings.from.${layer}`)}`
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
    if (k.kind === 'gate') {
      const patch = (c: GateConfig | null) => void write(layer, configPatch(k, layer === 'app', c), rowId(k))
      return (
        <>
          {gateMenu((own ?? inh) as GateConfig | false | undefined, patch, aria)}
          {own === undefined && <span className="ovr">{t('factorySettings.inherits')}</span>}
        </>
      )
    }
    if (k.kind === 'pick')
      return (
        <Select
          label={aria}
          className={`fac-in${own === undefined ? ' inh' : ''}`}
          value={shown(own)}
          onChange={(v) => set(v || null)}
          options={[
            { value: '', label: `${t('factorySettings.inherits')} · ${shown(inh)}` },
            ...(k.picks?.map((p) => ({ value: p, label: p })) ?? []),
          ]}
        />
      )
    const id = `${rowId(k)}:${layer}`
    const commit = (text: string) => {
      const x = text.trim()
      const val = x ? valueOf(k, x) : null
      if (val === undefined) return flag(id, t('factorySettings.bad', { key: k.path }))
      flag(id)
      if (x === shown(own)) return
      if (val === null || shown(val) !== shown(own)) set(val)
    }
    // a list: Enter is a line, a value's end; leaving it writes, as ⌘/Ctrl+Enter and Esc do (the page's Esc would
    // close it with the text unsaved)
    if (k.kind === 'list')
      return (
        <>
          <textarea
            key={shown(own)}
            aria-label={aria}
            {...invalid(id)}
            className={`textarea fac-in mono brief${own === undefined ? ' inh' : ''}`}
            rows={2}
            defaultValue={shown(own)}
            placeholder={shown(inh)}
            spellCheck={false}
            onBlur={(e) => commit(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' && !(e.key === 'Enter' && (e.metaKey || e.ctrlKey))) return
              e.preventDefault()
              e.currentTarget.blur()
            }}
          />
          {errLine(id)}
        </>
      )
    return (
      <>
        <input
          key={shown(own)}
          aria-label={aria}
          {...invalid(id)}
          className={`input fac-in mono${own === undefined ? ' inh' : ''}`}
          defaultValue={shown(own)}
          placeholder={shown(inh)}
          spellCheck={false}
          onBlur={(e) => commit(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && commit(e.currentTarget.value)}
        />
        {errLine(id)}
      </>
    )
  }

  const keyRow = (k: FacKey) => {
    const r = rowOf(v!, k)
    const from = r.from
    const fromFile = pid && !editableIn(r, edited)
    const lock = pid && !fromFile ? mergeLock(v!, k.path, edited) : undefined
    const stops = !lock && stopsOf(k, edited)
    const val = (x: unknown) => valueText(k, x, v!.host.typesafe?.model)
    // a project's tab reads as text; a row's Change opens its editors
    const text = copy && open !== rowId(k)
    const canEdit = k.scope !== 'project' || !(fromFile || lock)
    const plain = (x: unknown) => <span className="mono">{x === undefined ? '—' : val(x)}</span>
    const warn = (...xs: unknown[]) => {
      const w = xs.map((x) => valueWarn(v!, k, x)).find(Boolean)
      return w && <div className="warn">{t(...w)}</div>
    }
    const top_ = shownIn(r, k, top === 'app')
    return (
      <div
        key={rowId(k)}
        className="setting-row fac-row"
        data-row={rowId(k)}
        data-from={from}
      >
        <div className="setting-label">
          <b>{t(`factorySettings.key.${k.label}`, k.vars)}</b>
          <span className="xs muted mono">{k.path}</span>
        </div>
        <div className="setting-ctl">
          <span className="hstack gap-1 flex-wrap">
            {pid && k.scope !== 'project' && <span className="xs muted">{topWord}</span>}
            {text && plain(k.scope === 'project' ? undefined : (r[top] ?? top_))}
            {!text && k.scope !== 'project' && (
              <>
                {editor(k, top, r[top], top_)}
                {r[top] !== undefined && (
                  <button
                    type="button"
                    className="btn ghost sm"
                    title={t('factorySettings.clearHost')}
                    aria-label={t('factorySettings.clearHost')}
                    onClick={() => save(k, top, null)}
                  >
                    ↺
                  </button>
                )}
              </>
            )}
            {k.scope !== 'project' && warn(r[top])}
          </span>
          {pid && k.scope !== 'host' && (
            <span className="hstack gap-1 flex-wrap">
              <span className="xs muted">{t('factorySettings.project')}</span>
              {text || lock ? (
                plain(edited === 'repo' && !fromFile && !lock ? (r.repo ?? r.eff) : r.eff)
              ) : fromFile ? (
                <span className="fileval mono">
                  {val(r.file)}
                  <span className="ovr">{t('factorySettings.inFile')}</span>
                </span>
              ) : (
                <>
                  {edited === 'repo'
                    ? editor(k, 'repo', r.repo, shownIn(r, k, false))
                    : editor(k, 'local', r.local, r.from === 'local' ? undefined : r.eff)}
                  {edited === 'repo' && r.repo !== undefined && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      title={t('factorySettings.clearRepo')}
                      aria-label={t('factorySettings.clearRepo')}
                      onClick={() => save(k, 'repo', null)}
                    >
                      ↺
                    </button>
                  )}
                </>
              )}
              {warn(r[edited], r.eff)}
              {lock && <span className="ovr">{t(`factorySettings.${lock}`, { host, copy: copy?.label ?? host })}</span>}
              {!fromFile && edited === 'repo' && notApplied(r.repo, from) && (
                <span className="ovr">{t('factorySettings.notApplied')}</span>
              )}
              {!fromFile && r.struck && r.from !== 'local' && (
                <span className="ovr">
                  {t('factorySettings.inFileIgnored')}: {val(r.file)}
                </span>
              )}
            </span>
          )}
          <span className="hstack gap-1 flex-wrap">
            {chip(from)} {pid && r.struck && chip('file', true)}
          </span>
          <span className="hstack gap-1 flex-wrap">
            {copy && canEdit && (
              <button
                type="button"
                className="btn sm ghost"
                aria-label={`${t(text ? 'archive.own' : 'factorySettings.done')}: ${k.path}`}
                onClick={() => setOpen(text ? rowId(k) : '')}
              >
                {t(text ? 'archive.own' : 'factorySettings.done')}
              </button>
            )}
            {text && canEdit ? null : fromFile ? (
              <span className="muted">{t('factorySettings.editFile')}</span>
            ) : (
              pid
              && !lock
              && r.from === 'local' && (
                <button
                  type="button"
                  className="btn sm"
                  title={t('factorySettings.resetTip')}
                  onClick={() => save(k, 'local', null)}
                >
                  {t('factorySettings.reset')}
                </button>
              )
            )}
            {stops && canEdit && !text && <div className="warn">{t('factorySettings.resetStops')}</div>}
            {at === rowId(k) && <Mark s={s} />}
          </span>
        </div>
      </div>
    )
  }

  const topWord = copy
    ? t('factorySettings.col.hosts')
    : app
      ? t('settings.allHosts')
      : t('factorySettings.col.host', { host })
  const head = (
    <thead>
      <tr>
        <th>{t('factorySettings.col.key')}</th>
        <th>
          {copy
            ? t('factorySettings.col.hosts')
            : app
              ? t('settings.allHosts')
              : t('factorySettings.col.host', { host })}
        </th>
        {pid && (
          <th>
            {copy ? t('factorySettings.project') : t('factorySettings.col.project', { project: proj?.name ?? pid })}
          </th>
        )}
        <th>{t('factorySettings.col.from')}</th>
        <th />
      </tr>
    </thead>
  )

  // The line's own models of a task: one list per layer; a change writes the whole list to the edited layer. The repo
  // layer's list is its own, else the one under it, applied or not (held, or a file's or local one over it).
  const resumeBtn = (key: string) => (
    <button
      type="button"
      className="btn sm"
      onClick={() => void resume(key)}
    >
      {t('factory.providerResume')}
    </button>
  )
  const poolRow = (k: LineTask, e: LineModel, i: number, xs: LineModel[]) => {
    const setPool = (l: LineModel[]) => void write(edited, poolPatch(k, l))
    const outs = providers.filter((p) => p.agent === e.agent)
    // its key leaves the effort out: a cycle keeps the row (and its focus)
    return (
      <tr
        key={`${k}:${i}:${e.agent}:${e.model ?? ''}`}
        data-entry={configText(e)}
        data-task={k}
      >
        <td className="mono">{i + 1}</td>
        <td>
          {menu(
            e,
            (c) => setPool(xs.map((x, j) => (j === i ? { ...c, ...(e.off && { off: true }) } : x))),
            `${i + 1} · ${t('factorySettings.pool.model')}`,
          )}
        </td>
        <td>
          <Switch
            aria-label={`${configName(e)} ${t('factorySettings.pool.on')}`}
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
        <td className="muted">
          {t(
            i
              ? 'factorySettings.pool.next'
              : k === 'code'
                ? 'factorySettings.pool.firstCode'
                : 'factorySettings.pool.first',
          )}
        </td>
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
            icon="trash"
            label={t('factorySettings.pool.remove')}
            onClick={() => setPool(xs.filter((_, j) => j !== i))}
          />
        </td>
      </tr>
    )
  }

  const poolSec = (k: LineTask) => {
    const pool = poolOf(v!, k, edited === 'local' ? 'project' : edited)
    const xs =
      edited === 'local'
        ? pool.list
        : edited === 'app'
          ? (pool.app ?? pool.def)
          : edited === 'host'
            ? (pool.host ?? pool.app ?? pool.def)
            : pool.under
    return (
      <Sec
        key={k}
        id={`factory-${k}`}
        title={t(`factorySettings.group.${k}`)}
        note={t(`factorySettings.groupHint.${k}`)}
        head={
          <>
            <span className="grow" />
            {pool.from === 'default' && pool.row ? <span className="muted">{t('task.title')}</span> : chip(pool.from)}
            {(edited === 'app' || edited === 'host') && pool[edited] && (
              <button
                type="button"
                className="btn sm"
                onClick={() => void write(edited, poolPatch(k, null))}
              >
                {t('task.reset')}
              </button>
            )}
            {edited === 'repo' && pool.repo && (
              <>
                {notApplied(pool.repo, pool.from) && <span className="ovr">{t('factorySettings.notApplied')}</span>}
                <button
                  type="button"
                  className="btn ghost sm"
                  title={t('factorySettings.clearRepo')}
                  aria-label={t('factorySettings.clearRepo')}
                  onClick={() => void write('repo', poolPatch(k, null))}
                >
                  ↺
                </button>
              </>
            )}
            {pid && pool.from === 'local' && (
              <button
                type="button"
                className="btn sm"
                title={t('factorySettings.resetTip')}
                onClick={() => void write('local', poolPatch(k, null))}
              >
                {t('factorySettings.reset')}
              </button>
            )}
          </>
        }
      >
        {pid && edited === 'local' && pool.from === 'local' && (
          <small className="muted">
            {t('factorySettings.pool.hostList', {
              list: pool.under.map(configName).join(', '),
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
            {!xs.length && (
              <tr>
                <td />
                <td
                  className="muted"
                  colSpan={5}
                >
                  {t('spawn.agentsAll')}
                </td>
              </tr>
            )}
            {xs.map((e, i) => poolRow(k, e, i, xs))}
            {providers
              .filter((p) => k === 'review' && !xs.some((e) => e.agent === p.agent))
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
        <div className="hrow gap-2">
          {menu(adds[k], (c) => setAdds((x) => ({ ...x, [k]: c })), t(`factorySettings.group.${k}`))}
          <button
            type="button"
            className="btn sm"
            onClick={() => void write(edited, poolPatch(k, [...xs, adds[k]]))}
          >
            {t(`factorySettings.pool.add.${k}`)}
          </button>
        </div>
      </Sec>
    )
  }

  // The auto-pass rules: one list per layer, as the pool's; a change writes the whole list to the edited layer.
  const auto = v && autoOf(v)
  const rules = auto && (edited === 'repo' ? auto.under : auto.list)
  const setRules = (xs: AutoRule[]) => void write(edited, autoPatch(xs))
  // a move or a removal renumbers the rules: their cap fields' errors go
  const renumber = (xs: AutoRule[]) => (
    setBad((b) => Object.fromEntries(Object.entries(b).filter(([id]) => !id.startsWith('auto.')))),
    setRules(xs)
  )
  const capCell = (r: AutoRule, i: number, xs: AutoRule[], f: AutoCap, id = `auto.${i}.${f}`) => (
    <>
      <input
        key={`${i}:${r[f] ?? ''}`}
        aria-label={`${i + 1} · ${t(`factorySettings.auto.${f}`)}`}
        {...invalid(id)}
        className="input fac-in mono"
        defaultValue={r[f] ?? ''}
        placeholder={t('factorySettings.auto.noCap')}
        spellCheck={false}
        onBlur={(e) => {
          const n = autoCap(f, e.currentTarget.value)
          if (n === undefined) return flag(id, t('factorySettings.bad', { key: `auto.${f}` }))
          flag(id)
          if (n !== (r[f] ?? null)) setRules(xs.map((x, j) => (j === i ? withCap(x, f, n) : x)))
        }}
      />
      {errLine(id)}
    </>
  )

  // A role's cell in a layer: its own model and brief, editable; a project's over another layer's starts from that one.
  const roles = v ? rolesOf(v) : []
  const roleCell = (r: (typeof roles)[number], layer: Layer) => {
    const own = r[layer],
      inh = layer === 'local' ? (r.file ?? r.repo ?? r.host ?? r.app) : layer === 'repo' ? (r.host ?? r.app) : undefined
    if (layer === top && !own) return <span className="muted">—</span>
    if (layer !== top && !own && r.from === 'file')
      return (
        <span className="fileval">
          <span className="mono">{r.file?.model}</span>
          <span className="ovr">{t('factorySettings.inFile')}</span>
        </span>
      )
    const base = own ?? inh
    const brief = (text: string) => {
      const x = text.trim()
      if (x !== (own?.brief ?? '')) void write(layer, rolePatch(r.name, { ...base, brief: x }))
    }
    // the role's config whole (a project's over another layer's keeps that one's brief)
    const pick = ({ agent: _, ...c }: AgentConfig) =>
      void write(layer, rolePatch(r.name, { brief: base?.brief ?? '', model: null, effort: null, fast: null, ...c }))
    const lay = t(layer === 'local' ? 'factorySettings.project' : `factorySettings.from.${layer}`)
    return (
      <span className="hrow gap-1">
        {menu(base ?? { agent: 'claude' }, pick, `${r.name} · ${t('factorySettings.role.model')} · ${lay}`, ['claude'])}
        <input
          key={`brief:${own?.brief ?? ''}`}
          className={`input fac-in brief${own ? '' : ' inh'}`}
          aria-label={`${r.name} · ${t('factorySettings.role.brief')} · ${lay}`}
          defaultValue={own?.brief ?? ''}
          placeholder={inh?.brief ?? t('factorySettings.role.brief')}
          onBlur={(e) => brief(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && brief(e.currentTarget.value)}
        />
        {layer === 'repo' && notApplied(own, r.from) && <span className="ovr">{t('factorySettings.notApplied')}</span>}
        {own && (
          <IconButton
            icon="trash"
            label={t('factorySettings.role.remove')}
            onClick={() => void write(layer, rolePatch(r.name, null))}
          />
        )}
      </span>
    )
  }

  // A group's key rows under its heading; classes and budgets folded (raw tuning, rarely changed).
  const keyGroup = (g: (typeof FACTORY_GROUPS)[number]) => {
    const ks = FACTORY_KEYS.filter(
      (k) =>
        k.group === g
        && (copy || pid || k.scope !== 'project')
        && (copy || !(app && (k.scope === 'host' || k.path === 'on'))),
    )
    if (!ks.length) return null
    const rows = (
      <>
        <GroupHead g={g} />
        {ks.map(keyRow)}
      </>
    )
    return g === 'classes' ? (
      <details
        key={g}
        className="fac-adv"
      >
        <summary className="xs muted">{t('factorySettings.advanced')}</summary>
        {rows}
      </details>
    ) : (
      <div key={g}>{rows}</div>
    )
  }
  const untrusted = !!v?.file && !(v.trust?.state === 'trusted' && proj?.trustMode !== 'unsafe')

  return (
    <>
      {copy ? (
        !at && <Mark s={s} />
      ) : (
        <div className="hrow gap-2 fac-pick">
          {!app && <b>{t('factorySettings.project')}</b>}
          {!app && (
            <Select
              name="factory-project"
              label={t('factorySettings.project')}
              value={pid}
              onChange={(v) => (setBad({}), setAt(''), setPid(projects.find((p) => p.id === v)?.id ?? ''))}
              options={[
                ...projects.map((p) => ({ value: p.id, label: p.name })),
                { value: '', label: t('factorySettings.hostOnly') },
              ]}
            />
          )}
          <span className="grow" />
          {!at && <Mark s={s} />}
        </div>
      )}
      {!copy && (
        <div className="fac-legend muted">
          {(['default', 'app', 'host', 'repo', 'file', 'local'] as const).map((f, i) => (
            <span
              key={f}
              className={`hstack gap-1${f === edited ? ' cur' : ''}`}
            >
              {i > 0 && <span className="faint">→</span>}
              {chip(f)}
            </span>
          ))}
          {pid && <span>{t('factorySettings.legend')}</span>}
        </div>
      )}
      {!h.connected && !copy && <div className="banner warn">{t('factorySettings.offline', { host })}</div>}
      {pid && untrusted && <div className="banner warn">{t('factorySettings.untrusted')}</div>}
      {v?.warning && <div className="banner warn">{v.warning}</div>}
      <Err e={s.err} />
      <Err
        e={h.connected ? err : ''}
        retry={reload}
      />
      {v && (
        <section className="section">
          <span className="section-label">{t('factorySettings.block.run')}</span>
          {keyGroup('line')}
          {keyGroup('classes')}
          {poolSec('code')}
        </section>
      )}
      {v && (
        <section className="section">
          <span className="section-label">{t('factorySettings.block.gate')}</span>
          {keyGroup('merge')}
          {keyGroup('decide')}
          {keyGroup('watch')}
          {poolSec('review')}
          {v && auto && rules && (
            <Sec
              id="factory-auto"
              title={t('factorySettings.group.auto')}
              note={t('factorySettings.groupHint.auto')}
              head={
                <>
                  <span className="grow" />
                  {chip(auto.from)}
                  {edited === 'repo' && auto.repo && notApplied(auto.repo, auto.from) && (
                    <span className="ovr">{t('factorySettings.notApplied')}</span>
                  )}
                  {edited === 'repo' && auto.repo && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      title={t('factorySettings.clearRepo')}
                      aria-label={t('factorySettings.clearRepo')}
                      onClick={() => void write('repo', autoPatch(null))}
                    >
                      ↺
                    </button>
                  )}
                  {pid && auto.from === 'local' && (
                    <button
                      type="button"
                      className="btn sm"
                      title={t('factorySettings.resetTip')}
                      onClick={() => void write('local', autoPatch(null))}
                    >
                      {t('factorySettings.reset')}
                    </button>
                  )}
                </>
              }
            >
              {rules.length ? (
                <table className="fac-table pool">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>{t('factorySettings.auto.from')}</th>
                      <th>{t('factorySettings.auto.maxUsd')}</th>
                      <th>{t('factorySettings.auto.maxTurns')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {rules.map((r, i) => (
                      <tr
                        key={i} // not its source: a pick keeps the select (and its focus)
                        data-rule={r.from}
                      >
                        <td className="mono">{i + 1}</td>
                        <td>
                          <Select
                            label={`${i + 1} · ${t('factorySettings.auto.from')}`}
                            className="fac-in"
                            value={r.from}
                            onChange={(v) => {
                              const from = FACTORY_AUTO_FROM.find((f) => f === v)
                              if (from) setRules(rules.map((x, j) => (j === i ? { ...x, from } : x)))
                            }}
                            options={FACTORY_AUTO_FROM.map((f) => ({ value: f, label: f }))}
                          />
                        </td>
                        <td>{capCell(r, i, rules, 'maxUsd')}</td>
                        <td>{capCell(r, i, rules, 'maxTurns')}</td>
                        <td className="pool-acts">
                          <IconButton
                            icon="arrowUp"
                            label={t('factorySettings.pool.up')}
                            disabled={!i}
                            onClick={() => renumber(moved(rules, i, -1))}
                          />
                          <IconButton
                            icon="arrowDown"
                            label={t('factorySettings.pool.down')}
                            disabled={i === rules.length - 1}
                            onClick={() => renumber(moved(rules, i, 1))}
                          />
                          <IconButton
                            icon="trash"
                            label={t('factorySettings.auto.remove')}
                            onClick={() => renumber(rules.filter((_, j) => j !== i))}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="muted">{t('factorySettings.auto.none')}</p>
              )}
              {nextAutoFrom(rules) && (
                <div className="hrow gap-2">
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => setRules([...rules, { from: nextAutoFrom(rules)! }])}
                  >
                    {t('factorySettings.auto.add')}
                  </button>
                </div>
              )}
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
                    .filter((r) => pid || r.host || r.app)
                    .map((r) => {
                      const from = r.from
                      return (
                        <tr
                          key={r.name}
                          data-role={r.name}
                        >
                          <td className="key">{r.name}</td>
                          <td>{roleCell(r, top)}</td>
                          {pid && <td>{roleCell(r, edited)}</td>}
                          <td>
                            {chip(from)}
                            {pid && r.file && r.from !== 'file' && chip('file', true)}
                            {pid && (r.host || r.app || r.repo) && (r.local || r.file) && (
                              <span className="ovr">{t('factorySettings.role.merged')}</span>
                            )}
                          </td>
                          <td>
                            {pid && r.from === 'local' && (r.host || r.app || r.repo) && (
                              <button
                                type="button"
                                className="btn sm"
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
              {!roles.length && <small className="muted">{t('factorySettings.role.none')}</small>}
              <div className="hrow gap-2">
                <input
                  className="input mono"
                  value={role.name}
                  placeholder={t('factorySettings.role.name')}
                  aria-label={t('factorySettings.role.name')}
                  onChange={(e) => setRole({ ...role, name: e.target.value.toLowerCase() })}
                />
                {menu(role.c, (c) => setRole({ ...role, c }), t('factorySettings.role.model'), ['claude'])}
                <input
                  className="input grow"
                  value={role.brief}
                  placeholder={t('factorySettings.role.brief')}
                  aria-label={t('factorySettings.role.brief')}
                  onChange={(e) => setRole({ ...role, brief: e.target.value })}
                />
                <button
                  type="button"
                  className="btn sm"
                  disabled={!role.name.trim()}
                  onClick={() =>
                    void write(
                      edited,
                      rolePatch(role.name.trim(), {
                        ...configOf(slotOf(role.c)),
                        agent: 'claude',
                        brief: role.brief.trim(),
                      }),
                    ).then((ok) => ok && setRole({ name: '', brief: '', c: { agent: 'claude' } }))
                  }
                >
                  {t('factorySettings.role.add')}
                </button>
              </div>
            </Sec>
          )}
        </section>
      )}
      {v && (
        <section className="section">
          <span className="section-label">{t('factorySettings.block.capacity')}</span>
          {keyGroup('queue')}
          {app && <Slots client={client} />}
        </section>
      )}
    </>
  )
}

const SLOTS = ['1', '2', '3', '4'] as const
// Capacity by host group (the design's slots table): each host's own wip (factory.wip, its slots), one value a group.
// A pick writes it to each connected host of the group; hosts of mixed values pick none. Total: the slots of its hosts.
function Slots({ client }: { client: Pick<Client, 'call'> }) {
  const src = kitSource() ?? ''
  const groups = useGroups(src)
  const at = useHostGroups(src)
  const up = state.hosts.filter((h) => h.connected).map((h) => h.name)
  const load = () => up.forEach((h) => void readSettings(client.call, h).catch(() => {}))
  useEffect(() => up.forEach((h) => void readKits(client.call, h).catch(() => {})), [up.join()]) // each host's group
  useEffect(() => {
    if (src) void readGroups(client.call, src).catch(() => {})
    load()
  }, [src, up.join()])
  // a string: a stable value between renders
  const wip: Record<string, number | undefined> = JSON.parse(
    useDomainValue('hosts', (st) =>
      JSON.stringify(Object.fromEntries(up.map((h) => [h, st.by[h]?.reads.settings?.v?.host.factory?.wip]))),
    ),
  )
  const s = useSave()
  if (!groups) return null
  const set = (hosts: string[], n: number) =>
    s.go(() =>
      Promise.all(hosts.map((h) => client.call(h, 'settings.setHost', { patch: { factory: { wip: n } } }))).then(load),
    )
  return (
    <>
      <div className="hrow gap-2 items-baseline flex-wrap">
        <b>{t('factorySettings.slots.title')}</b>
        <span className="xs muted">{t('factorySettings.slots.hint')}</span>
        <Mark s={s} />
      </div>
      <Err e={s.err} />
      <table className="table">
        <thead>
          <tr>
            <th>{t('factorySettings.slots.group')}</th>
            <th>{t('factorySettings.slots.perHost')}</th>
            <th>{t('factorySettings.slots.total')}</th>
          </tr>
        </thead>
        <tbody>
          {groupList(groups).map((g) => {
            const hosts = up.filter((h) => at[h] === g.id)
            const vals = [...new Set(hosts.map((h) => wip[h]))]
            const one = vals.length === 1 ? vals[0] : undefined
            const total = hosts.reduce((n, h) => n + (wip[h] ?? 0), 0)
            return (
              <tr key={g.id}>
                <td>
                  <b>{g.name}</b> <span className="meta">{t('factorySettings.slots.hosts', { n: hosts.length })}</span>
                </td>
                <td>
                  {hosts.length ? (
                    <Seg
                      name={`slots-${g.id}`}
                      label={`${g.name}: ${t('factorySettings.slots.perHost')}`}
                      value={one === undefined ? '' : String(one)}
                      onChange={(v) => void set(hosts, Number(v))}
                      options={SLOTS.map((x) => ({ value: x, label: x }))}
                    />
                  ) : (
                    <span className="meta">—</span>
                  )}
                </td>
                <td className="xs">
                  {hosts.some((h) => wip[h] === undefined) ? t('factorySettings.slots.noCap') : total}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </>
  )
}

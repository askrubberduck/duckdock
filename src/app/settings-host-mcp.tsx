/** @jsxImportSource react */
// Settings › host › MCP servers: the app's project MCP servers (All hosts: DockSettings.mcp) or a host's (HostSettings.mcp,
// hostd/mcp-run.ts) with the app's it runs beside them, read-only; on a hub's member the hub's, read-only: they run
// there, with a link to its page. A server marked incomplete (SettingsView.mcpMissing) lacks a secret on that host:
// it does not run there.
import { useState, type ReactNode } from 'react'

import { readSettings } from '../client/scope.ts'
import { hubOf, state } from '../client/store.ts'
import type { Client, HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { originKey, type DockSettings, type HostSettings } from '../protocol.ts'
import { chip } from './settings-host-factory.tsx'
import { useHostSettings } from './settings-host.tsx'
import { Err, KV, Loading, Mark, objOf, rowsOf, Sec, useLoad, useSave, type Rows } from './settings-kit.tsx'
import { List, ListRow, ListStatus } from './ui/list.tsx'

type Def = NonNullable<HostSettings['mcp']>[string]
export type Draft = { was: string | null; name: string; command: string; args: string; env: Rows; repos: string[] }

// Arguments as typed: split on spaces, a "quoted one" kept whole.
export const argsOf = (s: string) => [...s.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!)
const argsText = (a: string[] = []) => a.map((x) => (/\s/.test(x) ? `"${x}"` : x)).join(' ')
const draftOf = (name: string | null, d?: Def): Draft => ({
  was: name,
  name: name ?? '',
  command: d?.command ?? '',
  args: argsText(d?.args),
  env: rowsOf(d?.env),
  repos: d?.repos ?? [],
})
// The host settings' JSON merge patch for a saved draft (hostd merges it: a key left out stays, so a cleared one is
// null), or why it cannot be saved. A rename drops the old name.
export function mcpPatch(mcp: NonNullable<HostSettings['mcp']>, x: Draft): Record<string, unknown> | string {
  const name = x.name.trim()
  if (name !== x.was && Object.hasOwn(mcp, name)) return t('mcp.taken', { name })
  const args = argsOf(x.args),
    env = objOf(x.env),
    was = x.was === name ? mcp[name]?.env : undefined
  const envP = Object.keys(env).length
    ? { ...Object.fromEntries(Object.keys(was ?? {}).map((k) => [k, null])), ...env }
    : null
  return {
    ...(x.was && x.was !== name && { [x.was]: null }),
    [name]: { command: x.command.trim(), args: args.length ? args : null, env: envP, repos: x.repos },
  }
}
// The repos a server may list: every project's origin on the connected hosts, by its key, with the hosts it is on.
function origins() {
  const by = new Map<string, { origin: string; hosts: string[] }>()
  for (const h of state.hosts)
    for (const p of h.projects) {
      const at = p.approvedOrigin ?? p.origin, // the approved repository's servers, not an agent's set-url
        k = at && originKey(at)
      if (!at || !k) continue
      const x = by.get(k) ?? { origin: at, hosts: [] }
      if (!x.hosts.includes(h.name)) x.hosts.push(h.name)
      by.set(k, x)
    }
  return by
}

// missing: by server name, its incomplete marks; mark: beside each server's name (its layer's chip).
function Servers({
  mcp,
  edit,
  missing,
  mark,
  hide,
  none = t('mcp.none'),
}: {
  mcp: HostSettings['mcp']
  edit?: (name: string) => void
  missing?: (name: string) => string[]
  mark?: ReactNode
  hide?: boolean // none: no "None." line (the app's servers follow)
  none?: string
}) {
  const xs = Object.entries(mcp ?? {})
  if (!xs.length) return hide ? null : <p className="dim small">{none}</p>
  return (
    <List
      label={t('settings.page.mcp')}
      cols="minmax(120px, 1fr) minmax(160px, 2fr) minmax(100px, 1fr)"
      act={edit ? '80px' : undefined}
    >
      {xs.map(([n, d]) => {
        const miss = missing?.(n) ?? []
        return (
          <ListRow
            key={n}
            id={n}
            name={n}
            cells={[
              <span
                key="n"
                title={n}
              >
                {n} {mark}
              </span>,
              miss.length ? (
                <ListStatus
                  key="st"
                  role="err"
                  word={miss.join(' · ')}
                />
              ) : (
                <code
                  key="cmd"
                  title={[d.command, ...(d.args ?? [])].join(' ')}
                >
                  {[d.command, ...(d.args ?? [])].join(' ')}
                </code>
              ),
              <span
                key="repos"
                className="mono small"
              >
                {d.repos.map((r) => originKey(r) ?? r).join(', ')}
              </span>,
            ]}
            action={
              edit && (
                <button
                  className="sm"
                  onClick={() => edit(n)}
                >
                  {t('mcp.edit')}
                </button>
              )
            }
          />
        )
      })}
    </List>
  )
}

const missingText = (m: Record<string, string[]> | undefined, host: string, name: string) =>
  m?.[name] ? [t('mcp.missing', { names: m[name].join(', '), host })] : []
// ponytail: a name heuristic; a literal value under another name goes unwarned.
const SECRET_LIKE = /TOKEN|KEY|SECRET|PASSWORD|PASS|AUTH/i
// The All hosts env's literal values whose name looks secret: they reach every host and are never masked.
const literalSecrets = (env: Rows) =>
  env
    .filter(([k, v]) => k.trim() && SECRET_LIKE.test(k) && v && !/^\$\{secret:[^}]+\}$/.test(v.trim()))
    .map(([k]) => k.trim())

// app: writes a patch to the app layer (All hosts), which the page then edits, read from dock (dock.json), as GitPage's;
// else the host's layer.
export function McpPage({
  client,
  h,
  app,
  dock,
  toMcp,
}: {
  client: Client
  h: HostState
  app?: (patch: unknown) => Promise<unknown>
  dock?: DockSettings
  toMcp: (host: string) => void // another host's page: the hub's
}) {
  const { v: got, err, setHost, reload, loading } = useHostSettings(client, h)
  const v = got && app && dock ? { ...got, app: dock } : got
  const mcp = (app ? v?.app : v?.host)?.mcp
  const setLayer = (p: unknown) => (app ? app(p).then(reload) : setHost(p))
  // All hosts: each host's incomplete servers, from its own settings.get; a disconnected or failing one is not checked.
  // Loaded again as hosts come and go.
  const up = state.hosts.map((x) => `${x.name}:${x.connected}`).join(' ')
  const [each] = useLoad(
    () =>
      app
        ? Promise.all(
            state.hosts.map((x) =>
              x.connected
                ? readSettings(client.call, x.name).then(
                    (r) => ({ host: x.name, v: r }),
                    () => ({ host: x.name, v: undefined }),
                  )
                : Promise.resolve({ host: x.name, v: undefined }),
            ),
          )
        : Promise.resolve(null),
    [!!app, JSON.stringify(dock?.mcp), up],
  )
  // A host's own server of the name runs there instead: its marks are the host page's.
  const missing = (name: string) =>
    app
      ? (each ?? []).flatMap(({ host, v: r }) =>
          !r
            ? [t('mcp.unchecked', { host })]
            : Object.hasOwn(r.host.mcp ?? {}, name)
              ? []
              : missingText(r.mcpMissing, host, name),
        )
      : missingText(v?.mcpMissing, h.name, name)
  const fromApp = !app && v?.app?.mcp
  const appOnly = fromApp
    ? Object.fromEntries(Object.entries(fromApp).filter(([n]) => !Object.hasOwn(v.host.mcp ?? {}, n)))
    : undefined
  const [d, setD] = useState<Draft | null>(null)
  const s = useSave()
  const hub = hubOf(h.name)
  const [hubSettings, hubErr] = useLoad(() => (hub ? readSettings(client.call, hub) : Promise.resolve(null)), [hub])
  const set = (p: Partial<Draft>) => setD((x) => x && { ...x, ...p })
  const save = (x: Draft) =>
    s
      .go(async () => {
        const p = mcpPatch(mcp ?? {}, x)
        if (typeof p === 'string') throw new Error(p)
        return setLayer({ mcp: p })
      })
      .then((ok) => ok && setD(null))
  const remove = (name: string) => s.go(() => setLayer({ mcp: { [name]: null } })).then((ok) => ok && setD(null))
  const os = origins()
  const picks = d ? [...new Set([...[...os.values()].map((o) => o.origin), ...d.repos])] : []
  return (
    <>
      <Sec
        id="mcp"
        title={!app && hub ? t('mcp.own') : t('mcp.title')}
        head={
          <>
            <span className="grow" />
            <Mark s={s} />
            {!d && (
              <button
                className="sm"
                onClick={() => setD(draftOf(null))}
              >
                {t('mcp.add')}
              </button>
            )}
          </>
        }
      >
        <p className="dim">{app ? t('mcp.introApp') : t('mcp.intro', { host: h.name })}</p>
        {!app && !!h.hub?.length && <p className="small">{t('mcp.onHub', { members: h.hub.join(', ') })}</p>}
        <Err
          e={err}
          retry={reload}
        />
        <Loading on={loading} />
        {v && (
          <Servers
            mcp={mcp}
            edit={(n) => setD(draftOf(n, mcp?.[n]))}
            missing={missing}
            hide={!!appOnly && Object.keys(appOnly).length > 0}
            {...(!app && hub && { none: t('mcp.noneHub', { host: h.name }) })}
          />
        )}
        {appOnly && (
          <Servers
            mcp={appOnly}
            missing={missing}
            mark={chip('app')}
            hide
          />
        )}
        {!app
          && [...new Map(Object.values(v?.kitMcp ?? {}).map((x) => [x.kit.name, x.kit])).values()].map((kit) => (
            <Servers
              key={kit.name}
              mcp={Object.fromEntries(Object.entries(v!.kitMcp!).filter(([, x]) => x.kit.name === kit.name))}
              missing={missing}
              mark={<span className="badge accent">{t('mcp.fromKit', { kit: kit.title ?? kit.name })}</span>}
              hide
            />
          ))}
        {d && (
          <div className="mcp-edit">
            <label className="mcp-field">
              <span>{t('mcp.name')}</span>
              <input
                className="mono"
                value={d.name}
                spellCheck={false}
                onChange={(e) => set({ name: e.target.value })}
              />
            </label>
            <label className="mcp-field">
              <span>{t('mcp.command')}</span>
              <input
                className="mono"
                value={d.command}
                spellCheck={false}
                onChange={(e) => set({ command: e.target.value })}
              />
            </label>
            <label className="mcp-field">
              <span>{t('mcp.args')}</span>
              <input
                className="mono"
                value={d.args}
                spellCheck={false}
                onChange={(e) => set({ args: e.target.value })}
              />
              <small className="dim">{t('mcp.argsHint')}</small>
            </label>
            <div className="mcp-field">
              <span>{t('mcp.env')}</span>
              <KV
                rows={d.env}
                set={(env) => set({ env })}
                err={s.err}
                at={`${app ? 'dock' : 'host'}.mcp.${d.name.trim()}.env`}
              />
              <small className="dim">{app ? t('mcp.envHintApp') : t('mcp.envHint', { host: h.name })}</small>
              {app
                && literalSecrets(d.env).map((k) => (
                  <small
                    key={k}
                    className="err"
                  >
                    {t('mcp.literalSecret', { name: k })}
                  </small>
                ))}
            </div>
            <div className="mcp-field">
              <span>{t('mcp.repos')}</span>
              {picks.map((o) => {
                const on = d.repos.includes(o)
                const at = os.get(originKey(o) ?? '')?.hosts.join(', ')
                return (
                  <label
                    key={o}
                    className="mcp-repo"
                  >
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => set({ repos: on ? d.repos.filter((r) => r !== o) : [...d.repos, o] })}
                    />
                    <span className="mono small grow">{originKey(o) ?? o}</span>
                    {at && <span className="dim small mono">{at}</span>}
                  </label>
                )
              })}
              {!picks.length && <small className="dim">{t('mcp.noRepos')}</small>}
              <small className="dim">{t('mcp.reposHint')}</small>
            </div>
            <Err e={s.err} />
            <div className="mcp-actions">
              {d.was && (
                <button
                  className="ghost"
                  disabled={s.busy}
                  onClick={() => void remove(d.was!)}
                >
                  {t('mcp.remove')}
                </button>
              )}
              <span className="grow" />
              <button onClick={() => (setD(null), s.reset())}>{t('common.cancel')}</button>
              <button
                className="primary"
                disabled={s.busy || !d.name.trim() || !d.command.trim() || !d.repos.length}
                onClick={() => void save(d)}
              >
                {t('common.save')}
              </button>
            </div>
          </div>
        )}
        <small className="dim">{t('mcp.how')}</small>
      </Sec>
      {!app && hub && (
        <Sec
          id="mcp-hub"
          title={t('mcp.fromHub')}
          note={hub}
        >
          <Err e={hubErr} />
          {hubSettings && <Servers mcp={hubSettings.host.mcp} />}
          <small className="dim">
            {t('mcp.fromHubHint', { hub })}{' '}
            <button
              className="link small"
              onClick={() => toMcp(hub)}
            >
              {t('mcp.editOn', { host: hub })}
            </button>
          </small>
        </Sec>
      )}
    </>
  )
}

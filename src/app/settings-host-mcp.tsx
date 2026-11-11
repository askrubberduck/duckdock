/** @jsxImportSource react */
// Settings › host › MCP servers: the host's project MCP servers (HostSettings.mcp, hostd/mcp-run.ts), and on a hub's
// member the hub's, read-only: they run there.
import { useState } from 'react'

import { hubOf, state } from '../client/store.ts'
import type { Client, HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { originKey, type HostSettings } from '../protocol.ts'
import { useHostSettings } from './settings-host.tsx'
import { Err, KV, Loading, Mark, objOf, rowsOf, Sec, useLoad, useSave, type Rows } from './settings-kit.tsx'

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
      const k = p.origin && originKey(p.origin)
      if (!k) continue
      const x = by.get(k) ?? { origin: p.origin!, hosts: [] }
      if (!x.hosts.includes(h.name)) x.hosts.push(h.name)
      by.set(k, x)
    }
  return by
}

function List({ mcp, edit }: { mcp: HostSettings['mcp']; edit?: (name: string) => void }) {
  const xs = Object.entries(mcp ?? {})
  if (!xs.length) return <p className="dim small">{t('mcp.none')}</p>
  return (
    <>
      {xs.map(([n, d]) => (
        <div
          key={n}
          className="secret-row mcp-row"
        >
          <b className="mono">{n}</b>
          <code className="dim grow">{[d.command, ...(d.args ?? [])].join(' ')}</code>
          <span className="dim small mono">{d.repos.map((r) => originKey(r) ?? r).join(', ')}</span>
          {edit && (
            <button
              className="sm"
              onClick={() => edit(n)}
            >
              {t('mcp.edit')}
            </button>
          )}
        </div>
      ))}
    </>
  )
}

export function McpPage({ client, h }: { client: Client; h: HostState }) {
  const { hs, err, setHost, reload, loading } = useHostSettings(client, h)
  const [d, setD] = useState<Draft | null>(null)
  const s = useSave()
  const hub = hubOf(h.name)
  const [hubSettings, hubErr] = useLoad(
    () => (hub ? client.call(hub, 'settings.get', {}) : Promise.resolve(null)),
    [hub],
  )
  const set = (p: Partial<Draft>) => setD((x) => x && { ...x, ...p })
  const save = (x: Draft) =>
    s
      .go(async () => {
        const p = mcpPatch(hs?.mcp ?? {}, x)
        if (typeof p === 'string') throw new Error(p)
        return setHost({ mcp: p })
      })
      .then((ok) => ok && setD(null))
  const remove = (name: string) => s.go(() => setHost({ mcp: { [name]: null } })).then((ok) => ok && setD(null))
  const os = origins()
  const picks = d ? [...new Set([...[...os.values()].map((o) => o.origin), ...d.repos])] : []
  return (
    <>
      <Sec
        id="mcp"
        title={t('mcp.title')}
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
        <p className="dim">{t('mcp.intro', { host: h.name })}</p>
        {!!h.hub?.length && <p className="small">{t('mcp.onHub', { members: h.hub.join(', ') })}</p>}
        <Err
          e={err}
          retry={reload}
        />
        <Loading on={loading} />
        {hs && (
          <List
            mcp={hs.mcp}
            edit={(n) => setD(draftOf(n, hs.mcp?.[n]))}
          />
        )}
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
                at={`host.mcp.${d.name.trim()}.env`}
              />
              <small className="dim">{t('mcp.envHint', { host: h.name })}</small>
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
      {hub && (
        <Sec
          id="mcp-hub"
          title={t('mcp.fromHub')}
          note={hub}
        >
          <Err e={hubErr} />
          {hubSettings && <List mcp={hubSettings.host.mcp} />}
          <small className="dim">{t('mcp.fromHubHint', { hub })}</small>
        </Sec>
      )}
    </>
  )
}

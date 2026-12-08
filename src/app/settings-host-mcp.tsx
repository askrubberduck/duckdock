/** @jsxImportSource react */
// Settings › MCP Relay: the relay servers of every host in one table (client/env-list.ts relayRows), a row a name, with
// the hosts that have it and where it is set: a group (HostGroup.mcp, group.put on the kits' source), a host's own layer
// (HostSettings.mcp, settings.setHost) or a kit (read-only here). A host that lacks a secret of one does not run it
// there (SettingsView.mcpMissing). A new server can be taken from an agent's own (mcp.found) and serves all repos ("*").
import { useEffect, useState } from 'react'

import {
  envCan,
  foundRows,
  groupMcp,
  type McpFrom,
  mcpEditable,
  putMcp,
  relayRows,
  type RelayRow,
} from '../client/env-list.ts'
import { groupList, kitSource } from '../client/kit-look.ts'
import { useGroups } from '../client/kit-reads.ts'
import { readGroups, readSettings } from '../client/scope.ts'
import { state } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { originKey, SECRET_LIKE, SECRET_ONLY, secretArgs, type HostSettings } from '../protocol.ts'
import { Err, KV, Mark, objOf, rowsOf, Sec, useLoad, useSave, type Rows } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { List, ListRow, ListStatus } from './ui/list.tsx'

type Def = NonNullable<HostSettings['mcp']>[string]
type At = Exclude<McpFrom, { k: 'kit' }>
export type Draft = {
  was: string | null
  name: string
  command: string
  args: string
  env: Rows
  repos: string[]
  at: At
}
const ALL = '*' // mcp-run.ts lists: every origin

// Arguments as typed: split on spaces, a "quoted one" kept whole.
export const argsOf = (s: string) => [...s.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!)
const argsText = (a: string[] = []) => a.map((x) => (/\s/.test(x) ? `"${x}"` : x)).join(' ')
const draftOf = (name: string | null, at: At, d?: Def): Draft => ({
  was: name,
  name: name ?? '',
  command: d?.command ?? '',
  args: argsText(d?.args),
  env: rowsOf(d?.env),
  repos: d?.repos ?? [ALL],
  at,
})
// The server as a layer holds it, from a saved draft: what is empty goes.
const serverOf = (x: Draft): Def => {
  const args = argsOf(x.args),
    env = objOf(x.env)
  return {
    command: x.command.trim(),
    ...(args.length && { args }),
    ...(Object.keys(env).length && { env }),
    repos: x.repos,
  }
}
// The host settings' JSON merge patch for a saved draft (hostd merges it: a key left out stays, so a cleared one is
// null), or why it cannot be saved. A rename drops the old name.
export function mcpPatch(mcp: NonNullable<HostSettings['mcp']>, x: Draft): Record<string, unknown> | string {
  const name = x.name.trim()
  if (name !== x.was && Object.hasOwn(mcp, name)) return t('mcp.taken', { name })
  const d = serverOf(x),
    was = x.was === name ? mcp[name]?.env : undefined
  return {
    ...(x.was && x.was !== name && { [x.was]: null }),
    [name]: {
      command: d.command,
      args: d.args ?? null,
      env: d.env ? { ...Object.fromEntries(Object.keys(was ?? {}).map((k) => [k, null])), ...d.env } : null,
      repos: d.repos,
    },
  }
}
// A draft into its layer (mcp: that layer's servers): a group's through group.put, a host's through its settings put.
export async function saveMcp(call: Client['call'], x: Draft, mcp: NonNullable<HostSettings['mcp']>) {
  const p = mcpPatch(mcp, x)
  if (typeof p === 'string') throw new Error(p)
  if (x.at.k === 'host') await call(x.at.host, 'settings.setHost', { patch: { mcp: p } })
  else
    await putMcp(
      call,
      x.name.trim(),
      serverOf(x),
      x.at.groups,
      x.was ? { name: x.was, groups: x.at.groups } : undefined,
    )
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
// A group's env values reach every host of its groups unmasked: a secret-looking name's literal is warned of.
const literalSecrets = (env: Rows) =>
  env.filter(([k, v]) => k.trim() && SECRET_LIKE.test(k) && v && !SECRET_ONLY.test(v.trim())).map(([k]) => k.trim())
const atKey = (a: At) => (a.k === 'group' ? `g/${a.groups.join(',')}` : `h/${a.host}`)

// copy: dock.json here is a moved panel's copy, its groups read-only (envCan).
export function McpPage({ client, copy }: { client: Client; copy: boolean }) {
  const src = kitSource() ?? ''
  const groups = useGroups(src)
  useEffect(() => void (src && readGroups(client.call, src).catch(() => {})), [src])
  const canGroups = envCan({ copy, remote: isRemote }).vars
  const gs = groups ? groupMcp(groups) : null
  const up = state.hosts.filter((x) => x.connected).map((x) => x.name)
  const [views, err, reload] = useLoad(
    () =>
      Promise.all(
        up.map((host) =>
          readSettings(client.call, host).then(
            (v) => [[host, v] as const],
            () => [],
          ),
        ),
      ).then((x) => x.flat()),
    [up.join(' ')],
  )
  const hubs = Object.fromEntries(state.hosts.flatMap((h) => (h.hub?.length ? [[h.name, h.hub]] : [])))
  const rows = relayRows(groups, views ?? [], hubs)
  const [d, setD] = useState<Draft | null>(null)
  const [row, setRow] = useState<RelayRow | null>(null) // the row an edit opened
  const adding = !!d && !d.was
  const [found] = useLoad(
    () =>
      adding
        ? Promise.all(
            up.map((host) =>
              client.call(host, 'mcp.found', {}).then(
                (r) => [host, r.servers] as const,
                () => [host, []] as const,
              ),
            ),
          ).then(foundRows)
        : Promise.resolve(null),
    [adding, up.join(' ')],
  )
  const s = useSave()
  const set = (p: Partial<Draft>) => setD((x) => x && { ...x, ...p })
  const hostMcp = (host: string) => views?.find(([h]) => h === host)?.[1].host.mcp ?? {}
  const defAt = (name: string, at: At) => (at.k === 'group' ? gs?.get(name)?.def : hostMcp(at.host)[name])
  const editable = (f: McpFrom): f is At => mcpEditable(f, canGroups && !!src)
  const done = () => Promise.all([src && readGroups(client.call, src), reload()])
  const save = (x: Draft) =>
    s
      .go(async () => {
        const group = Object.fromEntries([...(gs ?? [])].map(([n, r]) => [n, r.def]))
        await saveMcp(client.call, x, x.at.k === 'group' ? group : hostMcp(x.at.host))
        await done()
      })
      .then((ok) => ok && setD(null))
  const remove = (x: Draft) =>
    s
      .go(async () => {
        if (x.at.k === 'host') await client.call(x.at.host, 'settings.setHost', { patch: { mcp: { [x.was!]: null } } })
        else await putMcp(client.call, x.was!, null, [], { name: x.was!, groups: x.at.groups })
        await done()
      })
      .then((ok) => ok && setD(null))
  // «Where»: a new server's group (main first) or one host; an edit's, the row's own sources
  const wheres: At[] =
    d?.was && row
      ? row.from.filter(editable)
      : [
          ...(groups && canGroups && src ? groupList(groups).map((g): At => ({ k: 'group', groups: [g.id] })) : []),
          ...up.map((host): At => ({ k: 'host', host })),
        ]
  const whereName = (a: At) =>
    a.k === 'host' ? a.host : a.groups.map((id) => groups?.groups[id]?.name ?? id).join(', ')
  const os = origins()
  const all = !!d?.repos.includes(ALL)
  const picks = d && !all ? [...new Set([...[...os.values()].map((o) => o.origin), ...d.repos])] : []
  const fromText = (f: McpFrom) =>
    f.k === 'kit'
      ? t('mcp.fromKit', { kit: f.kit.title ?? f.kit.name })
      : f.k === 'host'
        ? t('mcp.fromHost', { host: f.host })
        : t('mcp.fromGroup', { group: whereName(f) })
  const pickFound = (i: number) => {
    const f = found?.[i]
    const one = f?.hosts.length === 1 && wheres.find((a) => a.k === 'host' && a.host === f.hosts[0])
    if (f)
      set({ name: f.name, command: f.command, args: argsText(f.args), env: rowsOf(f.env), ...(one && { at: one }) })
  }
  return (
    <Sec
      id="mcp"
      title={t('mcp.title')}
      head={
        <>
          <span className="grow" />
          <Mark s={s} />
          {!d && !!wheres.length && (
            <button
              className="sm"
              onClick={() => (setRow(null), setD(draftOf(null, wheres[0]!)))}
            >
              {t('mcp.add')}
            </button>
          )}
        </>
      }
    >
      <p className="dim">{t('mcp.introApp')}</p>
      <Err
        e={err}
        retry={reload}
      />
      {!rows.length ? (
        <p className="dim small">{t('mcp.none')}</p>
      ) : (
        <List
          label={t('settings.page.mcp')}
          cols="minmax(110px, 1fr) minmax(150px, 2fr) minmax(90px, 1fr) minmax(120px, 1.3fr) minmax(90px, 1fr)"
          act="80px"
          head={[t('mcp.name'), t('mcp.command'), t('mcp.repos'), t('mcp.hosts'), t('mcp.whereSet')]}
        >
          {rows.map((r, i) => {
            const cmd = [r.def.command, ...(r.def.args ?? [])].join(' '),
              at = r.from.find(editable)
            return (
              <ListRow
                key={i}
                id={`${r.name}/${i}`}
                name={r.name}
                cells={[
                  <span
                    key="n"
                    title={r.name}
                  >
                    {r.name}
                  </span>,
                  r.missing.length ? (
                    <ListStatus
                      key="st"
                      role="err"
                      word={r.missing
                        .map((m) => t('mcp.missing', { names: m.names.join(', '), host: m.host }))
                        .join(' · ')}
                    />
                  ) : (
                    <code
                      key="cmd"
                      title={cmd}
                    >
                      {cmd}
                    </code>
                  ),
                  <span
                    key="repos"
                    className="mono small"
                  >
                    {r.def.repos.includes(ALL)
                      ? t('mcp.allShort')
                      : r.def.repos.map((x) => originKey(x) ?? x).join(', ')}
                  </span>,
                  <span
                    key="hosts"
                    className="mono small"
                  >
                    {[...r.hosts, ...r.via.map((v) => t('mcp.viaHub', v))].join(', ')}
                  </span>,
                  <span key="from">
                    {r.from.map((f) =>
                      f.k === 'kit' ? (
                        <span
                          key={f.kit.name}
                          className="badge accent"
                        >
                          {fromText(f)}
                        </span>
                      ) : (
                        <span key={atKey(f)}>{fromText(f)} </span>
                      ),
                    )}
                  </span>,
                ]}
                action={
                  at
                  && !d && (
                    <button
                      className="sm"
                      onClick={() => (setRow(r), setD(draftOf(r.name, at, r.def)))}
                    >
                      {t('mcp.edit')}
                    </button>
                  )
                }
              />
            )
          })}
        </List>
      )}
      {d && (
        <div className="mcp-edit">
          {adding && (
            <label className="mcp-field">
              <span>{t('mcp.fromAgent')}</span>
              <select
                value=""
                onChange={(e) => pickFound(Number(e.target.value))}
              >
                <option value="">—</option>
                {(found ?? []).map((f, i) => (
                  <option
                    key={i}
                    value={i}
                  >
                    {[f.name, f.agents.join(', '), f.hosts.join(', '), f.from].join(' · ')}
                  </option>
                ))}
              </select>
              <small className="dim">{t('mcp.fromAgentHint')}</small>
            </label>
          )}
          <label className="mcp-field">
            <span>{t('mcp.name')}</span>
            <input
              className="mono"
              value={d.name}
              spellCheck={false}
              onChange={(e) => set({ name: e.target.value })}
            />
            <small className="dim">{t('mcp.nameHint')}</small>
            {d.at.k === 'host' && gs?.has(d.name.trim()) && (
              <small className="dim">{t('mcp.overGroup', { host: d.at.host })}</small>
            )}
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
            {secretArgs(argsOf(d.args)) && <small className="err">{t('mcp.literalArg')}</small>}
          </label>
          <div className="mcp-field">
            <span>{t('mcp.env')}</span>
            <KV
              rows={d.env}
              set={(env) => set({ env })}
              err={s.err}
              at={`${d.at.k === 'host' ? 'host.' : ''}mcp.${d.name.trim()}.env`}
            />
            <small className="dim">{t('mcp.envHintApp')}</small>
            {d.at.k === 'group'
              && literalSecrets(d.env).map((k) => (
                <small
                  key={k}
                  className="err"
                >
                  {t('mcp.literalSecret', { name: k })}
                </small>
              ))}
          </div>
          <label className="mcp-field">
            <span>{t('mcp.where')}</span>
            <select
              value={atKey(d.at)}
              disabled={wheres.length < 2}
              onChange={(e) => {
                const at = wheres.find((a) => atKey(a) === e.target.value)!
                setD(d.was ? draftOf(d.was, at, defAt(d.was, at)) : { ...d, at })
              }}
            >
              {(['group', 'host'] as const).map((k) => {
                const xs = wheres.filter((a) => a.k === k)
                return (
                  !!xs.length && (
                    <optgroup
                      key={k}
                      label={t(k === 'group' ? 'settings.page.groups' : 'mcp.oneHost')}
                    >
                      {xs.map((a) => (
                        <option
                          key={atKey(a)}
                          value={atKey(a)}
                        >
                          {whereName(a)}
                        </option>
                      ))}
                    </optgroup>
                  )
                )
              })}
            </select>
            <small className="dim">{t('mcp.whereHint')}</small>
          </label>
          <div className="mcp-field">
            <span>{t('mcp.repos')}</span>
            <label className="mcp-repo">
              <input
                type="checkbox"
                checked={all}
                onChange={() => set({ repos: all ? [] : [ALL] })}
              />
              <span>{t('mcp.allRepos')}</span>
            </label>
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
            {!all && !picks.length && <small className="dim">{t('mcp.noRepos')}</small>}
            <small className="dim">{t(all ? 'mcp.allReposHint' : 'mcp.reposHint')}</small>
          </div>
          <Err e={s.err} />
          <div className="mcp-actions">
            {d.was && (
              <button
                className="ghost"
                disabled={s.busy}
                onClick={() => void remove(d)}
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
  )
}

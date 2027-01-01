/** @jsxImportSource react */
// Settings › MCP Relay: the relay servers of every host in one table (client/settings/env-list.ts relayRows), a row a name, with
// the hosts that have it and where it is set: a group (HostGroup.mcp, group.put on the kits' source), a host's own layer
// (HostSettings.mcp, settings.setHost) or a kit (read-only here). A host that lacks a secret of one does not run it
// there (SettingsView.mcpMissing). A new server can be taken from an agent's own (mcp.found) and serves all repos ("*").
// Below it the agents' own servers, each with a switch for the chats here (HostSettings.mcpOff).
import { useEffect, useState } from 'react'

import { groupList, kitSource } from '../../client/kits/look.ts'
import { useGroups } from '../../client/kits/reads.ts'
import { AGENT_NAME } from '../../client/look.ts'
import { readGroups, useViewReads } from '../../client/scope.ts'
import {
  envCan,
  foundRows,
  groupMcp,
  type McpFrom,
  mcpEditable,
  mcpOffPatch,
  ownRows,
  putMcp,
  relayRows,
  type RelayRow,
} from '../../client/settings/env-list.ts'
import { connectedHosts, state } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { originKey, plainSecrets, type HostSettings } from '../../protocol.ts'
import { isRemote } from '../tauri.ts'
import { List, ListRow, ListStatus } from '../ui/list.tsx'
import { Select } from '../ui/menu.tsx'
import { ConfirmDialog, Empty, Switch } from '../ui/ui.tsx'
import { Err, KV, Leave, Mark, objOf, rowsOf, Sec, useLoad, useSave, type Rows } from './kit.tsx'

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
const ALL = '*' // hostd/mcp/run.ts lists: every origin

// Arguments as typed: split on spaces, a "quoted one" kept whole.
const argsOf = (s: string) => [...s.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!)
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
const atKey = (a: At) => (a.k === 'group' ? `g/${a.groups.join(',')}` : `h/${a.host}`)

// copy: dock.json here is a moved panel's copy, its groups read-only (envCan).
export function McpPage({ client, copy }: { client: Client; copy: boolean }) {
  const src = kitSource() ?? ''
  const groups = useGroups(src)
  useEffect(() => void (src && readGroups(client.call, src).catch(() => {})), [src])
  const canGroups = envCan({ copy, remote: isRemote }).vars
  const gs = groups ? groupMcp(groups) : null
  const up = connectedHosts()
  // each connected host's settings as the hosts domain last read them, read again as the page opens and after a save
  const { known, read } = useViewReads(client.call, 'settings', up, true)
  const views = up.flatMap((host) => (known[host] ? [[host, known[host]] as const] : []))
  const reload = () => Promise.all(up.map((host) => read(host).catch(() => {})))
  useEffect(() => void reload(), [up.join(' ')])
  const hubs = Object.fromEntries(state.hosts.flatMap((h) => (h.hub?.length ? [[h.name, h.hub]] : [])))
  const rows = relayRows(groups, views, hubs)
  const [d, setD] = useState<Draft | null>(null)
  const [opened, setOpened] = useState<Draft | null>(null) // d as its form opened
  const edit = (r: RelayRow | null, x: Draft) => (setRow(r), setOpened(x), setD(x))
  const [row, setRow] = useState<RelayRow | null>(null) // the row an edit opened
  const [asking, setAsking] = useState<string | null>(null) // the server whose Remove server asks first
  const adding = !!d && !d.was
  const [found] = useLoad(
    () =>
      Promise.all(
        up.map((host) =>
          client.call(host, 'mcp.found', {}).then(
            (r) => [host, r.servers] as const,
            () => [host, []] as const,
          ),
        ),
      ).then(foundRows),
    [up.join(' ')],
  )
  const offOn = (host: string) => views.find(([h]) => h === host)?.[1].host.mcpOff
  const own = ownRows(found ?? [], offOn, (host, name) =>
    rows.some(
      (r) =>
        r.name === name
        && r.def.repos.includes(ALL)
        && (r.hosts.includes(host) ? !r.missing.some((m) => m.host === host) : r.via.some((v) => v.host === host)),
    ),
  )
  // each host on its own: one that refuses it (an older hostd) does not keep the others from it
  const turn = (r: (typeof own)[number], on: boolean) =>
    sOwn.go(async () => {
      const patch = mcpOffPatch(r.name, on)
      const done = await Promise.allSettled(r.hosts.map((host) => client.call(host, 'settings.setHost', { patch })))
      await reload()
      const bad = done.find((x) => x.status === 'rejected')
      if (bad) throw bad.reason
    })
  const s = useSave()
  const sOwn = useSave()
  const set = (p: Partial<Draft>) => setD((x) => x && { ...x, ...p })
  // warned, not refused: the human may keep a literal (hostd refuses it from an agent); an empty value holds none
  const plain =
    d
    && plainSecrets({
      ...serverOf(d),
      env: Object.fromEntries(d.env.filter(([k, v]) => k.trim() && v.trim()).map(([k, v]) => [k.trim(), v.trim()])),
    })
  const hostMcp = (host: string) => views.find(([h]) => h === host)?.[1].host.mcp ?? {}
  const defAt = (name: string, at: At) => (at.k === 'group' ? gs?.get(name)?.def : hostMcp(at.host)[name])
  const editable = (f: McpFrom): f is At => !isRemote && mcpEditable(f, canGroups && !!src)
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
          ...(isRemote ? [] : up.map((host): At => ({ k: 'host', host }))),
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
    <>
      <Sec
        id="mcp"
        title={t('mcp.title')}
        head={
          <>
            <span className="grow" />
            <Mark s={s} />
            {!d && !!wheres.length && (
              <button
                className="btn sm"
                onClick={() => edit(null, draftOf(null, wheres[0]!))}
              >
                {t('mcp.add')}
              </button>
            )}
          </>
        }
      >
        <p className="muted">{t('mcp.introApp')}</p>
        {!rows.length ? (
          <Empty>{t('mcp.none')}</Empty>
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
                      className="mono"
                    >
                      {r.def.repos.includes(ALL)
                        ? t('mcp.allShort')
                        : r.def.repos.map((x) => originKey(x) ?? x).join(', ')}
                    </span>,
                    <span
                      key="hosts"
                      className="mono"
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
                        className="btn sm"
                        onClick={() => edit(r, draftOf(r.name, at, r.def))}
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
          <div className="card">
            <Leave
              on={d !== opened}
              discard={() => setD(null)}
            />
            {adding && (
              <label className="vstack gap-1">
                <span>{t('mcp.fromAgent')}</span>
                <Select
                  label={t('mcp.fromAgent')}
                  value=""
                  onChange={(v) => v && pickFound(Number(v))}
                  options={[
                    { value: '', label: '—' },
                    ...(found ?? []).map((f, i) => ({
                      value: String(i),
                      label: [f.name, f.agents.join(', '), f.hosts.join(', '), f.from].join(' · '),
                    })),
                  ]}
                />
                <small className="muted">{t('mcp.fromAgentHint')}</small>
              </label>
            )}
            <label className="vstack gap-1">
              <span>{t('mcp.name')}</span>
              <input
                className="input mono"
                value={d.name}
                spellCheck={false}
                onChange={(e) => set({ name: e.target.value })}
              />
              <small className="muted">{t('mcp.nameHint')}</small>
              {d.at.k === 'host' && gs?.has(d.name.trim()) && (
                <small className="muted">{t('mcp.overGroup', { host: d.at.host })}</small>
              )}
            </label>
            <label className="vstack gap-1">
              <span>{t('mcp.command')}</span>
              <input
                className="input mono"
                value={d.command}
                spellCheck={false}
                onChange={(e) => set({ command: e.target.value })}
              />
            </label>
            <label className="vstack gap-1">
              <span>{t('mcp.args')}</span>
              <input
                className="input mono"
                value={d.args}
                spellCheck={false}
                onChange={(e) => set({ args: e.target.value })}
              />
              <small className="muted">{t('mcp.argsHint')}</small>
              {plain?.line && <small className="err">{t('mcp.plainLine')}</small>}
            </label>
            <div className="vstack gap-1">
              <span>{t('mcp.env')}</span>
              <KV
                rows={d.env}
                set={(env) => set({ env })}
                err={s.err}
                at={`${d.at.k === 'host' ? 'host.' : ''}mcp.${d.name.trim()}.env`}
              />
              <small className="muted">{t('mcp.envHintApp')}</small>
              {plain?.env.map((k) => (
                <small
                  key={k}
                  className="err"
                >
                  {t('mcp.plainEnv', { name: k })}
                </small>
              ))}
            </div>
            <label className="vstack gap-1">
              <span>{t('mcp.where')}</span>
              <Select
                label={t('mcp.where')}
                value={atKey(d.at)}
                disabled={wheres.length < 2}
                onChange={(v) => {
                  const at = wheres.find((a) => atKey(a) === v)!
                  setD(d.was ? draftOf(d.was, at, defAt(d.was, at)) : { ...d, at })
                }}
                options={(['group', 'host'] as const).flatMap((k) =>
                  wheres
                    .filter((a) => a.k === k)
                    .map((a) => ({
                      value: atKey(a),
                      label: whereName(a),
                      aside: t(k === 'group' ? 'settings.page.groups' : 'mcp.oneHost'),
                    })),
                )}
              />
              <small className="muted">{t('mcp.whereHint')}</small>
            </label>
            <div className="vstack gap-1">
              <span>{t('mcp.repos')}</span>
              <label className="hrow gap-2">
                <input
                  className="cb"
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
                    className="hrow gap-2"
                  >
                    <input
                      className="cb"
                      type="checkbox"
                      checked={on}
                      onChange={() => set({ repos: on ? d.repos.filter((r) => r !== o) : [...d.repos, o] })}
                    />
                    <span className="mono grow">{originKey(o) ?? o}</span>
                    {at && <span className="muted mono">{at}</span>}
                  </label>
                )
              })}
              {!all && !picks.length && <small className="muted">{t('mcp.noRepos')}</small>}
              <small className="muted">{t(all ? 'mcp.allReposHint' : 'mcp.reposHint')}</small>
            </div>
            <Err e={s.err} />
            <div className="hrow gap-2">
              {d.was && (
                <button
                  className="btn ghost"
                  disabled={s.busy}
                  onClick={() => setAsking(d.was!)}
                >
                  {t('mcp.remove')}
                </button>
              )}
              <span className="grow" />
              <button
                className="btn"
                onClick={() => (setD(null), s.reset())}
              >
                {t('common.cancel')}
              </button>
              <button
                className="btn solid"
                disabled={s.busy || !d.name.trim() || !d.command.trim() || !d.repos.length}
                onClick={() => void save(d)}
              >
                {t('common.save')}
              </button>
            </div>
            {asking && asking === d.was && (
              <ConfirmDialog
                text={t('mcp.removeAsk', { name: d.was })}
                act={() => remove(d)}
                close={() => setAsking(null)}
              />
            )}
          </div>
        )}
        <small className="muted">{t('mcp.how')}</small>
      </Sec>
      {!!own.length && (
        <Sec
          id="mcp-own"
          title={t('mcp.agents')}
          save={sOwn}
        >
          <p className="muted">{t('mcp.agentsIntro')}</p>
          <List
            label={t('mcp.agents')}
            cols="minmax(110px, 1fr) minmax(150px, 2fr) minmax(150px, 1.6fr) minmax(90px, 1fr)"
            act="120px"
            head={[t('mcp.name'), t('mcp.command'), t('mcp.agentsOf'), t('mcp.hosts')]}
          >
            {own.map((r, i) => {
              const cmd = [r.command, ...(r.args ?? [])].join(' ')
              return (
                <ListRow
                  key={i}
                  id={`${r.name}/${i}`}
                  name={r.name}
                  off={!r.on && !r.relayed}
                  cells={[
                    r.name,
                    <code
                      key="cmd"
                      title={cmd}
                    >
                      {cmd}
                    </code>,
                    r.agents.map((a) => AGENT_NAME[a]).join(', '),
                    <span
                      key="hosts"
                      className="mono"
                    >
                      {r.hosts.join(', ')}
                    </span>,
                  ]}
                  action={
                    r.relayed ? (
                      <span className="muted">{t('mcp.byRelay')}</span>
                    ) : (
                      <Switch
                        aria-label={t('mcp.ownSwitch', { name: r.name })}
                        checked={r.on}
                        disabled={isRemote || sOwn.busy}
                        onChange={(e) => void turn(r, e.target.checked)}
                      />
                    )
                  }
                />
              )
            })}
          </List>
          <Err e={sOwn.err} />
          <small className="muted">{t('mcp.agentsNot')}</small>
        </Sec>
      )}
    </>
  )
}

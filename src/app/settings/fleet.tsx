/** @jsxImportSource react */
// Settings › Fleet: one nav item each for the projects and the hosts, each a table with a filter (the design's
// settings-all and multihost). A row opens that project's or host's own page.
import { useEffect, useState } from 'react'

import { groupName, kitSource } from '../../client/kits/look.ts'
import { useGroups, useHostGroups } from '../../client/kits/reads.ts'
import { hostLook } from '../../client/look.ts'
import { readGroups } from '../../client/scope.ts'
import { originOf, type Group } from '../../client/sidebar.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { repoKey, type DockSettings } from '../../protocol.ts'
import { ListStatus } from '../ui/list.tsx'
import { Empty } from '../ui/ui.tsx'

const Filter = ({ q, set, ph }: { q: string; set: (q: string) => void; ph: string }) => (
  <input
    type="search"
    className="input"
    style={{ width: 240 }}
    placeholder={ph}
    aria-label={ph}
    value={q}
    spellCheck={false}
    onChange={(e) => set(e.target.value)}
  />
)

// Projects: a row a repository, its hosts, how many settings its own layer sets.
export function ProjectsPage({
  repos,
  repoName,
  layer,
  open,
}: {
  repos: Group[]
  repoName: (g: Group) => string
  layer: DockSettings | undefined
  open: (g: Group) => void
}) {
  const [q, setQ] = useState('')
  const ql = q.trim().toLowerCase()
  const rows = repos.filter((g) => !ql || repoName(g).toLowerCase().includes(ql))
  const own = (g: Group) => {
    const k = repoKey(originOf(g))
    const n = k ? Object.keys(layer?.repos?.[k] ?? {}).length : 0
    return n ? t('fleet.own', { n }) : t('fleet.inherited')
  }
  return (
    <>
      <div className="hrow flex-wrap">
        <Filter
          q={q}
          set={setQ}
          ph={t('fleet.findProjects', { n: repos.length })}
        />
      </div>
      {rows.length ? (
        <table className="table">
          <thead>
            <tr>
              <th>{t('fleet.project')}</th>
              <th>{t('settings.group.hosts')}</th>
              <th>{t('fleet.overrides')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => (
              <tr key={g.key}>
                <td className="mono">
                  <b>{repoName(g)}</b>
                </td>
                <td className="meta">{[...new Set(g.on.map((o) => o.h.name))].join(', ')}</td>
                <td className="meta">{own(g)}</td>
                <td className="num">
                  <button
                    type="button"
                    className="btn ghost sm"
                    aria-label={`${t('fleet.configure')}: ${repoName(g)}`}
                    onClick={() => open(g)}
                  >
                    {t('fleet.configure')} ›
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty>{t('settings.searchEmpty')}</Empty>
      )}
    </>
  )
}

// Hosts: filter chips (all, offline), a row a host with its group and state; the hosts turned off below, each with
// Enable and Remove. add: Add host (none on a phone).
export function HostsPage({
  call,
  hosts,
  off,
  cur,
  open,
  add,
  enable,
  remove,
}: {
  call: Client['call']
  hosts: HostState[]
  off: string[]
  cur: string
  open: (host: string) => void
  add?: () => void
  enable: (host: string) => void
  remove: (host: string) => void
}) {
  const [q, setQ] = useState('')
  const [only, setOnly] = useState<'all' | 'down'>('all')
  const src = kitSource() ?? ''
  const groups = useGroups(src)
  const group = useHostGroups(src)
  useEffect(() => void (src && readGroups(call, src).catch(() => {})), [src])
  const down = hosts.filter((h) => !h.connected)
  const ql = q.trim().toLowerCase()
  const gname = (h: string) => (groups && group[h] ? groupName(groups, group[h]) : '')
  const rows = (only === 'down' ? down : hosts).filter(
    (h) => !ql || `${h.name} ${gname(h.name)}`.toLowerCase().includes(ql),
  )
  const chip = (k: 'all' | 'down', label: string) => (
    <button
      type="button"
      className={`chip${only === k ? ' on' : ''}`}
      aria-pressed={only === k}
      onClick={() => setOnly(k)}
    >
      {label}
    </button>
  )
  return (
    <>
      <div className="hrow flex-wrap">
        {chip('all', t('fleet.all', { n: hosts.length }))}
        {chip('down', t('fleet.offline', { n: down.length }))}
        <span className="grow" />
        <Filter
          q={q}
          set={setQ}
          ph={t('fleet.findHosts', { n: hosts.length })}
        />
        {add && (
          <button
            type="button"
            className="btn solid sm"
            onClick={add}
          >
            {t('cmd.addHost')}
          </button>
        )}
      </div>
      <table className="table">
        <thead>
          <tr>
            <th>{t('agents.col.host')}</th>
            <th>{t('settings.page.groups')}</th>
            <th>{t('agents.col.status')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((h) => {
            const l = hostLook(h)
            return (
              <tr key={h.name}>
                <td className="mono">
                  <b>{h.name}</b>
                  {h.name === cur && <span className="meta"> · {t('settings.nav.current')}</span>}
                  {!!h.hub?.length && <span className="meta"> · {t('settings.page.hub')}</span>}
                </td>
                <td>{gname(h.name) || '—'}</td>
                <td className="xs">
                  <ListStatus
                    role={l.role}
                    word={h.connected ? l.word : l.down}
                    hollow={!h.connected}
                    pulse={l.pulse}
                  />
                </td>
                <td className="num">
                  <button
                    type="button"
                    className="btn ghost sm"
                    aria-label={`${t('fleet.configure')}: ${h.name}`}
                    onClick={() => open(h.name)}
                  >
                    {t('fleet.configure')} ›
                  </button>
                </td>
              </tr>
            )
          })}
          {only === 'all'
            && off
              .filter((x) => !ql || x.toLowerCase().includes(ql))
              .map((x) => (
                <tr key={`off/${x}`}>
                  <td className="mono muted">{x}</td>
                  <td>—</td>
                  <td className="xs">
                    <ListStatus
                      role="muted"
                      word={t('settings.nav.off')}
                      hollow
                    />
                  </td>
                  <td className="num">
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => enable(x)}
                    >
                      {t('settings.hosts.enable')}
                    </button>{' '}
                    {x !== 'local' && (
                      <button
                        type="button"
                        className="btn sm danger"
                        onClick={() => remove(x)}
                      >
                        {t('settings.hosts.remove')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
        </tbody>
      </table>
      {!rows.length && !off.length && <Empty>{t('settings.searchEmpty')}</Empty>}
    </>
  )
}

/** @jsxImportSource react */
import { useEffect, useState } from 'react'

import { cpuText, memText, procRows, procTotals, type ProcSort, type ProcView } from '../client/procs.ts'
import { msg } from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { HostProcs } from '../protocol.ts'
import type { Client } from './modals.tsx'
import { Chev, Icon } from './ui/icons.tsx'
import { Popover, Seg } from './ui/menu.tsx'
import { IconButton } from './ui/ui.tsx'

const FEW = 10 // rows shown before Show more

// The title bar's resources button: the host's duckdock processes, their cpu and memory, read every 2 s while open.
export function ProcsButton({ h, call }: { h: HostState; call: Client['call'] }) {
  const [open, setOpen] = useState(false)
  return (
    <span className="procs-at">
      <IconButton
        icon="chart"
        label={t('procs.open')}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={!h.connected}
        onClick={() => setOpen(!open)}
      />
      {open && (
        <Procs
          h={h}
          call={call}
          close={() => setOpen(false)}
        />
      )}
    </span>
  )
}

function Procs({ h, call, close }: { h: HostState; call: Client['call']; close: () => void }) {
  const [p, setP] = useState<HostProcs | null>(null)
  const [err, setErr] = useState('')
  const [view, setView] = useState<ProcView>('tree')
  const [sort, setSort] = useState<ProcSort>('mem')
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const [all, setAll] = useState(false)
  useEffect(() => {
    let on = true
    const load = () =>
      call(h.name, 'host.procs', {}).then(
        (x) => on && (setP(x), setErr('')),
        (e) => on && setErr(msg(e)),
      )
    void load()
    const id = setInterval(load, 2000)
    return () => ((on = false), clearInterval(id))
  }, [h.name])
  const names = {
    chat: (id: string) => h.sessions.find((s) => s.id === id)?.title,
    workspace: (id: string) => h.workspaces.find((w) => w.id === id)?.name,
  }
  const rows = p ? procRows(p, view, sort, closed, names) : []
  const tot = p && procTotals(p)
  const fold = (k: string) => setClosed((c) => (c.has(k) ? new Set([...c].filter((x) => x !== k)) : new Set([...c, k])))
  const head = (k: ProcSort, label: string) => (
    <th
      className={`num ${sort === k ? 'on' : ''}`}
      aria-sort={sort === k ? 'descending' : 'none'}
    >
      <button
        type="button"
        onClick={() => setSort(k)}
      >
        {label}
        {sort === k && (
          <Icon
            name="arrowDown"
            size={12}
          />
        )}
      </button>
    </th>
  )
  return (
    <Popover
      anchor={(el) => el.parentElement!.getBoundingClientRect()}
      close={close}
      role="dialog"
      aria-label={t('procs.title')}
      className="procs"
    >
      <header>
        <h3>{t('procs.title')}</h3>
        <Seg
          value={view}
          onChange={setView}
          options={[
            { value: 'tree', label: t('procs.tree') },
            { value: 'chats', label: t('procs.chats') },
          ]}
        />
      </header>
      {tot && (
        <p className="procs-tot">
          {t('procs.cpu')} <b>{cpuText(tot.cpu)}</b> {t('procs.mem')} <b>{memText(tot.rss)}</b>
        </p>
      )}
      {err && <p className="err">{err}</p>}
      <table>
        <thead>
          <tr>
            <th>{t('procs.name')}</th>
            {head('cpu', t('procs.cpu'))}
            {head('mem', t('procs.mem'))}
          </tr>
        </thead>
        <tbody>
          {(all ? rows : rows.slice(0, FEW)).map((r) => (
            <tr key={r.key}>
              <td style={{ paddingLeft: `calc(var(--sp-2) + ${r.depth} * var(--sp-3))` }}>
                {r.kids ? (
                  <button
                    type="button"
                    className="fold"
                    aria-expanded={r.open}
                    onClick={() => fold(r.key)}
                  >
                    <Chev />
                    {r.label}
                  </button>
                ) : (
                  <span className="leaf">{r.label}</span>
                )}
              </td>
              <td className="num">{cpuText(r.cpu)}</td>
              <td className="num">{memText(r.rss)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > FEW && (
        <button
          type="button"
          className="ghost procs-more"
          onClick={() => setAll(!all)}
        >
          {t(all ? 'procs.less' : 'procs.more')}
        </button>
      )}
    </Popover>
  )
}

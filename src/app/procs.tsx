/** @jsxImportSource react */
import { useEffect, useState, type CSSProperties } from 'react'

import { cpuParts, memParts, procNames, procRows, type ProcSort, type ProcView } from '../client/procs.ts'
import { msg } from '../client/store.ts'
import { LOAD_HISTORY } from '../client/system.ts'
import type { HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { HostLoad as HostLoadData, HostProcs } from '../protocol.ts'
import type { Client } from './modals.tsx'
import { HostLoad } from './ui/host-load.tsx'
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
        icon="activity"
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

// host.procs every 2 s while on: its last answer, the last LOAD_HISTORY loads and the last error.
export function useHostProcs(call: Client['call'] | undefined, host: string, on: boolean) {
  const [p, setP] = useState<HostProcs | null>(null)
  const [hist, setHist] = useState<HostLoadData[]>([])
  const [err, setErr] = useState('')
  useEffect(() => {
    if (!on || !call) return
    let live = true
    setHist([])
    const load = () =>
      call(host, 'host.procs', {}).then(
        (x) => {
          if (!live) return
          setP(x)
          setErr('')
          setHist((s) => [...s, x.load].slice(-LOAD_HISTORY))
        },
        (e) => live && setErr(msg(e)),
      )
    void load()
    const id = setInterval(load, 2000)
    return () => ((live = false), clearInterval(id))
  }, [host, on])
  return { p, hist, err }
}

function Procs({ h, call, close }: { h: HostState; call: Client['call']; close: () => void }) {
  const { p, hist, err } = useHostProcs(call, h.name, true)
  const [view, setView] = useState<ProcView>('tree')
  const [sort, setSort] = useState<ProcSort>('mem')
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const [all, setAll] = useState(false)
  const rows = p ? procRows(p, view, sort, closed, procNames(h)) : []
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
  const num = ([v, u]: [string, string], sep = '') => (
    <td className="num">
      {v}
      <i>
        {sep}
        {u}
      </i>
    </td>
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
        <h3>
          {t('procs.title')} <span className="host-n">· {h.name}</span>
        </h3>
        <Seg
          value={view}
          onChange={setView}
          options={[
            { value: 'tree', label: t('procs.tree') },
            { value: 'chats', label: t('procs.chats') },
          ]}
        />
      </header>
      {hist.length > 0 && <HostLoad hist={hist} />}
      {err && <p className="err">{err}</p>}
      <table>
        <colgroup>
          <col />
          <col className="procs-cpu" />
          <col className="procs-mem" />
        </colgroup>
        <thead>
          <tr>
            <th>{t('procs.name')}</th>
            {head('cpu', t('procs.cpu'))}
            {head('mem', t('procs.mem'))}
          </tr>
        </thead>
        <tbody>
          {(all ? rows : rows.slice(0, FEW)).map((r) => (
            <tr
              key={r.key}
              className={r.kids ? 'kids' : undefined}
              onClick={r.kids ? () => fold(r.key) : undefined}
            >
              <td>
                <span
                  className={`procs-name ${r.depth === 0 && view === 'chats' ? 'grp' : ''}`}
                  style={{ '--d': r.depth } as CSSProperties}
                  title={r.label}
                >
                  {r.kids ? (
                    <button
                      type="button"
                      className="fold"
                      aria-expanded={r.open}
                      onClick={(e) => (e.stopPropagation(), fold(r.key))}
                    >
                      <Chev />
                      <span className="procs-label">{r.label}</span>
                    </button>
                  ) : (
                    <span className="leaf procs-label">{r.label}</span>
                  )}
                </span>
              </td>
              {num(cpuParts(r.cpu))}
              {num(memParts(r.rss), ' ')}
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

/** @jsxImportSource react */
import { useEffect, useState, type CSSProperties } from 'react'

import { cpuParts, loadLevel, memParts, procRows, procTotals, type ProcSort, type ProcView } from '../client/procs.ts'
import { msg } from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { HostProcs } from '../protocol.ts'
import type { Client } from './modals.tsx'
import { LcdText } from './ui/gauge.tsx'
import { Chev, Icon } from './ui/icons.tsx'
import { Popover, Seg } from './ui/menu.tsx'
import { IconButton } from './ui/ui.tsx'

const FEW = 10 // rows shown before Show more
const SPAN = 30 // the graphs' samples: a minute at one a 2 s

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

// A figure on the LCD over its last SPAN shares (0..1) as a graph, coloured by the latest share.
function Stat({ label, parts, shares }: { label: string; parts: [string, string]; shares: number[] }) {
  const now = shares.at(-1) ?? 0
  const pts = shares.map((s, i) => `${i},${(1 - Math.min(1, s)) * 10}`).join(' ')
  return (
    <div className={`procs-stat load-${loadLevel(now)}`}>
      {shares.length > 1 && (
        <svg
          viewBox={`0 0 ${SPAN - 1} 10`}
          preserveAspectRatio="none"
          aria-hidden
        >
          <polygon
            className="area"
            points={`${pts} ${shares.length - 1},10 0,10`}
          />
          <polyline
            className="line"
            points={pts}
          />
        </svg>
      )}
      <div className="procs-stat-h">
        {label}
        <em>{Math.round(now * 100)}%</em>
      </div>
      <LcdText
        text={parts[0]}
        unit={parts[1]}
      />
    </div>
  )
}

function Procs({ h, call, close }: { h: HostState; call: Client['call']; close: () => void }) {
  const [p, setP] = useState<HostProcs | null>(null)
  const [hist, setHist] = useState<{ cpu: number; mem: number }[]>([])
  const [err, setErr] = useState('')
  const [view, setView] = useState<ProcView>('tree')
  const [sort, setSort] = useState<ProcSort>('mem')
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const [all, setAll] = useState(false)
  useEffect(() => {
    let on = true
    setHist([])
    const load = () =>
      call(h.name, 'host.procs', {}).then(
        (x) => {
          if (!on) return
          const tot = procTotals(x)
          setP(x)
          setErr('')
          setHist((s) => [...s, { cpu: tot.cpu / (x.cores * 100), mem: tot.rss / x.mem }].slice(-SPAN))
        },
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
        <div className="procs-stats">
          <Stat
            label={t('procs.cpu')}
            parts={cpuParts(tot.cpu)}
            shares={hist.map((x) => x.cpu)}
          />
          <Stat
            label={t('procs.mem')}
            parts={memParts(tot.rss)}
            shares={hist.map((x) => x.mem)}
          />
        </div>
      )}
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

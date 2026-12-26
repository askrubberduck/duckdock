/** @jsxImportSource react */
import { useState, type CSSProperties } from 'react'

import { byteParts } from '../client/archive-rule.ts'
import { boxCount, boxLook, boxName } from '../client/box.ts'
import { cpuParts, cpuText, procNames, procRows, type ProcSort, type ProcView } from '../client/procs.ts'
import { useHostLoad } from '../client/scope.ts'
import { msg, type Client, type HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { BoxRow } from '../protocol.ts'
import { HostLoad } from './ui/host-load.tsx'
import { Chev, Icon } from './ui/icons.tsx'
import { Popover } from './ui/menu.tsx'
import { IconButton, Tab, Tabs } from './ui/ui.tsx'

const FEW = 10 // rows shown before Show more

// The sidebar foot's resources button: the host's duckdock processes, their cpu and memory, read every 2 s while open.
export function ProcsButton({ h, call }: { h: HostState; call: Client['call'] }) {
  const [open, setOpen] = useState(false)
  return (
    <span className="procs-at">
      <IconButton
        icon="gauge"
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

// host.procs every 2 s while on (client/host-domain.ts): its last answer, the last LOAD_HISTORY loads and the last error.
export function useHostProcs(host: string, on: boolean) {
  const e = useHostLoad(host, 'procs', on)
  return { p: e?.procs ?? null, hist: e?.load ?? [], err: e?.procsErr ?? '' }
}

function Procs({ h, call, close }: { h: HostState; call: Client['call']; close: () => void }) {
  const { p, hist, err } = useHostProcs(h.name, true)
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
    <td className="num trunc">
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
      side="up"
      close={close}
      role="dialog"
      aria-label={t('procs.title')}
      className="procs"
    >
      <header className="spread">
        <h3>
          {t('procs.title')} <span className="host-n">· {h.name}</span>
        </h3>
        <Tabs>
          <Tab
            on={view === 'tree'}
            onClick={() => setView('tree')}
          >
            {t('procs.tree')}
          </Tab>
          <Tab
            on={view === 'chats'}
            onClick={() => setView('chats')}
          >
            {t('procs.chats')}
          </Tab>
        </Tabs>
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
              <td className="trunc">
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
                      <span className="procs-label trunc">{r.label}</span>
                    </button>
                  ) : (
                    <span className="leaf procs-label trunc">{r.label}</span>
                  )}
                </span>
              </td>
              {num(cpuParts(r.cpu))}
              {num(byteParts(r.rss), ' ')}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > FEW && (
        <button
          type="button"
          className="btn ghost w-full procs-more"
          onClick={() => setAll(!all)}
        >
          {t(all ? 'procs.less' : 'procs.more')}
        </button>
      )}
      <Boxes
        h={h}
        call={call}
      />
    </Popover>
  )
}

// The host's containers under its processes, while it has some.
function Boxes({ h, call }: { h: HostState; call: Client['call'] }) {
  const l = useHostLoad(h.name, 'boxes', true)?.boxes
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set()) // asked to go, till the answer
  const [err, setErr] = useState('')
  if (!l?.boxes.length) return null
  const key = (b: BoxRow) => `${b.machine ?? ''} ${b.name}`
  const end = (b: BoxRow) => {
    setErr('')
    setGone((x) => new Set([...x, key(b)]))
    call(h.name, b.state === 'run' ? 'box.stop' : 'box.drop', { machine: b.machine, name: b.name })
      .catch((x) => setErr(msg(x)))
      .finally(() => setGone((x) => new Set([...x].filter((y) => y !== key(b)))))
  }
  return (
    <>
      <header className="spread">
        <h3>
          {t('box.title')} <span className="host-n">· {boxCount(l)}</span>
        </h3>
      </header>
      {err && <p className="err">{err}</p>}
      <table>
        <colgroup>
          <col />
          <col className="procs-cpu" />
          <col className="procs-mem" />
          <col className="procs-act" />
        </colgroup>
        <tbody>
          {l.boxes.map((b) => {
            const name = boxName(b, h),
              { role, word } = boxLook(b),
              up = b.state !== 'stopped',
              act = t(b.state === 'run' ? 'box.stop' : 'box.drop')
            return (
              <tr key={key(b)}>
                <td className="trunc">
                  <span
                    className="procs-name"
                    title={`${name} · ${word}`}
                  >
                    <span className={role}>{up ? '●' : '○'}</span>
                    <span className="leaf procs-label trunc">{name}</span>
                  </span>
                </td>
                <td className="num trunc">{up ? cpuText(b.cpu) : '—'}</td>
                <td className="num trunc">{up ? byteParts(b.rss).join(' ') : '—'}</td>
                <td>
                  {b.state !== 'build' && (
                    <IconButton
                      icon={b.state === 'run' ? 'stop' : 'trash'}
                      label={act}
                      aria-label={`${act}: ${name}`}
                      disabled={gone.has(key(b))}
                      onClick={() => end(b)}
                    />
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </>
  )
}

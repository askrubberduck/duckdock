/** @jsxImportSource react */
// Settings › Containers: the hosts as one pool. What each has free for commands, how many run there and whether it gives
// any; a row opens to its commands and its own settings.
import type { ReactNode } from 'react'

import { poolFree, poolRuns, poolRunText, poolSize, poolState } from '../../client/box/box.ts'
import { useDomainValue, useHostLoad } from '../../client/scope.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { isRemote } from '../tauri.ts'
import { List, ListRow, ListStatus } from '../ui/list.tsx'
import { Switch } from '../ui/ui.tsx'
import { Err, Sec, useSave } from './kit.tsx'

function PoolRow({
  h,
  call,
  s,
  children,
}: {
  h: HostState
  call: Client['call']
  s: ReturnType<typeof useSave>
  children: ReactNode
}) {
  const l = useHostLoad(h.name, 'boxes', h.connected)?.boxes,
    room = h.connected ? l?.pool.room : undefined,
    { role, word } = poolState(h, l)
  return (
    <ListRow
      id={h.name}
      name={h.name}
      cells={[
        h.name,
        <ListStatus
          key="st"
          role={role}
          word={word}
          hollow={role !== 'ok'}
        />,
        room ? poolSize(room) : '—',
        (room && l && poolRuns(l)) || '—',
      ]}
      action={
        l?.pool
        && !isRemote && (
          <Switch
            name={`pool-${h.name}`}
            title={t('box.f.giveHint')}
            aria-label={`${t('box.f.give')}: ${h.name}`}
            checked={l.pool.give}
            disabled={s.busy || !h.connected}
            onChange={(x) => {
              const give = x.target.checked ? null : false
              void s.go(() => call(h.name, 'settings.setHost', { patch: { box: { give } } }))
            }}
          />
        )
      }
      body={
        <fieldset
          className="host-page"
          disabled={!h.connected}
        >
          {!!l?.pool.runs?.length && (
            <Sec
              id="pool-runs"
              title={t('pool.col.runs')}
            >
              {l.pool.runs.map((r) => (
                <div key={`${r.at} ${r.cmd}`}>
                  <code>{r.cmd}</code> <span className="muted">{poolRunText(r)}</span>
                </div>
              ))}
            </Sec>
          )}
          {children}
        </fieldset>
      }
    />
  )
}

export function PoolHosts({
  call,
  hosts,
  open,
  setOpen,
  render,
}: {
  call: Client['call']
  hosts: HostState[]
  open: string | null
  setOpen: (host: string | null) => void
  render: (h: HostState) => ReactNode
}) {
  const s = useSave()
  const by = useDomainValue('hosts', (x) => x.by),
    on = hosts.flatMap((h) => (h.connected && by[h.name]?.boxes?.pool.room ? [by[h.name]!.boxes!] : []))
  const runs = on.reduce((n, l) => n + l.pool.room!.running, 0)
  return (
    <Sec
      id="hosts"
      title={t('box.pool')}
      head={
        !!on.length && (
          <span className="muted">
            {[
              t('pool.free', { size: poolSize(poolFree(on)), hosts: tn('pool.hosts', on.length) }),
              tn('pool.cmds', runs),
            ].join(' · ')}
          </span>
        )
      }
    >
      <p className="muted">{t('pool.hint')}</p>
      <Err e={s.err} />
      <List
        label={t('box.pool')}
        className="host-rows"
        cols="minmax(120px, 1.2fr) minmax(130px, 1.2fr) minmax(140px, 1.1fr) minmax(90px, 0.7fr)"
        act="60px"
        head={[t('agents.col.host'), t('agents.col.status'), t('pool.col.free'), t('pool.col.runs')]}
        open={open ?? undefined}
        setOpen={(x) => setOpen(x ?? null)}
      >
        {hosts.map((h) => (
          <PoolRow
            key={h.name}
            h={h}
            call={call}
            s={s}
          >
            {render(h)}
          </PoolRow>
        ))}
      </List>
    </Sec>
  )
}

/** @jsxImportSource react */
// Settings › Archive: dock.json's archive (one page for every host), run by serve on this machine (client/archive/run.ts), each
// host's last run as serve last sent it. With to "hub", the hub's members read theirs from the hub (archive.status, every
// 10 s while open) and run there (archive.now); the hub itself stays this machine's. Restore to…: a host's archive onto
// another connected host of its home (client/archive/pick.ts), confirmed first. Cleanup and checkpoints: every host's here,
// a host's own in its row (HostKeep), on the host's Overview where Archive can not edit it.
import { useEffect, useState } from 'react'

import { useArchiveOnHub } from '../../client/archive/hub.ts'
import { restoreHost, restoreTargets, type RestoreTarget } from '../../client/archive/pick.ts'
import { archiveEvery, archivedHost } from '../../client/archive/rule.ts'
import { bytes } from '../../client/format.ts'
import { archiveLook } from '../../client/look.ts'
import { dockHub, hubOf, state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { RETENTION_DAYS, type DockSettings } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { FolderPick } from '../dialogs/folders.tsx'
import { shelfOp } from '../shared.ts'
import { List, ListRow, ListStatus } from '../ui/list.tsx'
import { Seg } from '../ui/menu.tsx'
import { ConfirmDialog, IconButton, Switch, Tab, Tabs } from '../ui/ui.tsx'
import { CheckpointsField, HostKeep } from './host.tsx'
import { AutoField, DaysField, Err, Mark, Row, Sec, UnitField, useSave } from './kit.tsx'

export function ArchivePage({
  client,
  dock,
  save,
  initSub,
}: {
  client: Pick<WsClient, 'archive' | 'archiveRoot' | 'archiveNow' | 'archiveRestore' | 'removeHost' | 'call' | 'on'>
  dock?: DockSettings
  save: (patch: unknown) => Promise<unknown>
  initSub?: 'backups' | 'retention'
}) {
  const [status, setStatus] = useState(client.archive)
  useEffect(() => {
    const off = client.on((u) => void (u.type === 'archive' && setStatus(u.hosts)))
    return () => void off()
  }, [])
  const [open, setOpen] = useState<string | null>(null)
  const [add, setAdd] = useState('')
  const [browse, setBrowse] = useState(false) // the open row's folder picker
  const s = useSave()
  const rs = useSave() // a restore's error, under the hosts
  const [pick, setPick] = useState<string | null>(null) // the host whose Restore to… lists its targets
  const [ask, setAsk] = useState<{ from: string; to: RestoreTarget } | null>(null)
  const [restoring, setRestoring] = useState<string | null>(null)
  const [sub, setSub] = useState<'backups' | 'retention'>(initSub ?? 'backups')
  useEffect(() => void (initSub && setSub(initSub)), [initSub])
  const restore = (from: string, to: string) => (
    setRestoring(from),
    rs
      .go(() =>
        restoreHost(from, to, {
          restore: client.archiveRestore,
          workspaces: (h) => client.call(h, 'workspace.list', {}),
          rekey: (a, b) => shelfOp({ t: 'rekey', from: a, to: b }),
          removeHost: client.removeHost,
        }),
      )
      .finally(() => setRestoring(null))
  )
  const a = dock?.archive
  const hub = dockHub()
  const toHub = a?.to === 'hub'
  const { onHub, hubNow } = useArchiveOnHub(client.call, hub, toHub)
  const every = archiveEvery(a)
  const set = (archive: unknown) => s.go(() => save({ archive }))
  const setHost = (host: string, v: unknown) => set({ hosts: { [host]: v } })
  const ds = useSave(), // Cleanup's rows
    cs = useSave() // the checkpoints' row
  const keep = dock?.retentionDays ?? RETENTION_DAYS
  const allOff = !!a?.on && state.hosts.every((h) => !archivedHost(a, h.name))
  return (
    <>
      <Tabs>
        <Tab
          on={sub === 'backups'}
          onClick={() => setSub('backups')}
        >
          {t('archive.copies')}
        </Tab>
        <Tab
          on={sub === 'retention'}
          onClick={() => setSub('retention')}
        >
          {t('archive.cleanup')}
        </Tab>
      </Tabs>
      {sub === 'backups' && (
        <>
          <span className="xs muted">{t('archive.intro')}</span>
          <Row
            id="archive-on"
            title={t('archive.on')}
            desc={a?.on ? undefined : t('archive.onOffHint')}
            mark={<Mark s={s} />}
          >
            <Switch
              name="archive"
              aria-label={t('archive.on')}
              checked={!!a?.on}
              onChange={(e) => void set({ on: e.target.checked || null })}
            />
          </Row>
          <Err e={s.err} />
          {a?.on && (
            <>
              <Row
                id="archive-to"
                title={t('archive.to')}
                desc={t('archive.hubHint')}
              >
                <Seg
                  name="archive-to"
                  value={toHub ? 'hub' : 'mac'}
                  onChange={(v) => void set({ to: v === 'hub' ? v : null })}
                  options={[
                    { value: 'mac', label: t('archive.toMac') },
                    hub
                      ? { value: 'hub', label: t('archive.toHub', { host: hub }) }
                      : { value: 'hub', label: t('archive.toHubNone'), disabled: true },
                  ]}
                />
              </Row>
              <Row
                id="archive-dir"
                title={t('archive.dir')}
                desc={toHub ? undefined : t('archive.dirHint')}
              >
                {toHub ? (
                  <span className="mono">{onHub?.root ?? '…'}</span>
                ) : (
                  <AutoField
                    label=""
                    aria-label={t('archive.dir')}
                    value={a.dir ?? ''}
                    placeholder={client.archiveRoot()}
                    className="input mono"
                    name="archive-dir"
                    save={(x) => set({ dir: x || null })}
                  />
                )}
              </Row>
              <Row
                id="archive-every"
                title={t('archive.every')}
              >
                <UnitField
                  unit={t('archive.unitMin')}
                  label={t('archive.every')}
                  min={1}
                  value={String(every)}
                  save={(x) => set({ every: x ? Number(x) : null })}
                />
              </Row>
            </>
          )}
          <Row
            id="archive-checkpoints"
            title={t('archive.checkpoints')}
            desc={t('archive.checkpointsHint')}
            mark={<Mark s={cs} />}
          >
            <span className="hstack gap-2">
              <CheckpointsField
                value={dock?.checkpoints}
                save={(c) => cs.go(() => save({ checkpoints: c }))}
              />
            </span>
          </Row>
          <Err e={cs.err} />
        </>
      )}
      {sub === 'retention' && (
        <>
          <span className="xs muted">
            {t('archive.keepOwn')} <Mark s={ds} />
          </span>
          <Err e={ds.err} />
          <Row
            id="archive-clean"
            title={t('archive.clean')}
            desc={[t('archive.cleanHint'), !a?.on && t('archive.cleanOff')].filter(Boolean).join(' ')}
          >
            <span className="hstack gap-2">
              <DaysField
                value={a?.clean ?? 'off'}
                min={1}
                label={t('archive.clean')}
                save={(x) => ds.go(() => save({ archive: { clean: x === 'off' ? null : x } }))}
              />
            </span>
          </Row>
          <Row
            id="archive-retention"
            title={t('archive.history')}
            desc={t('archive.historyHint')}
          >
            <span className="hstack gap-2">
              <DaysField
                value={keep}
                min={30}
                label={t('archive.history')}
                save={(x) => ds.go(() => save({ retentionDays: x }))}
              />
            </span>
          </Row>
          <Row
            id="archive-workspaces"
            title={t('archive.workspaces')}
            desc={t('archive.workspacesHint')}
          >
            <span className="hstack gap-2">
              <DaysField
                value={dock?.archivedDays ?? 'off'}
                min={1}
                first={30}
                label={t('archive.workspaces')}
                save={(x) => ds.go(() => save({ archivedDays: x === 'off' ? null : x }))}
              />
            </span>
          </Row>
        </>
      )}
      {sub === 'backups' && (
        <Sec
          id="archive-hosts"
          title={t('archive.hosts')}
        >
          {allOff && <span className="xs warn">{t('archive.allOff')}</span>}
          <List
            label={t('archive.hosts')}
            className="archive-hosts"
            cols="minmax(120px, 1fr) minmax(160px, 1.6fr) 112px"
            act="300px"
            head={[t('archive.hostOnly'), t('archive.last'), t('archive.size')]}
            open={open ?? undefined}
            setOpen={(x) => (setOpen(x ?? null), setAdd(''), setPick(null), setBrowse(false))}
          >
            {state.hosts.map((h) => {
              const viaHub = toHub && !!hub && hubOf(h.name) === hub
              const st = viaHub ? onHub?.hosts[h.name] : status[h.name]
              const own = a?.hosts?.[h.name]?.on ?? true
              const look = archiveLook(a, h.name, st, {
                connected: h.connected,
                read: !viaHub || !!onHub,
                restoring: restoring === h.name,
              })
              const paths = a?.hosts?.[h.name]?.paths ?? []
              const setPaths = (p: string[]) => setHost(h.name, { paths: p.length ? p : null })
              const now = () =>
                void s.go(() => {
                  if (!viaHub) return client.archiveNow(h.name)
                  return hubNow(h.name)
                })
              const canNow = (viaHub || h.connected) && look.state !== 'off' && !st?.running
              const next = add.trim().replace(/(.)\/$/, '$1')
              const had = paths.includes(next)
              return (
                <ListRow
                  key={h.name}
                  id={h.name}
                  name={h.name}
                  off={look.state === 'off'}
                  cells={[
                    h.name,
                    <ListStatus
                      key="st"
                      role={h.trees && look.role !== 'err' ? 'warn' : look.role}
                      word={[look.word, viaHub && t('archive.onHub')].filter(Boolean).join(' · ')}
                      hollow={look.state === 'off'}
                      pulse={look.state === 'running' || look.state === 'restoring'}
                    />,
                    st?.size !== undefined ? (
                      <span
                        key="size"
                        className="mono"
                      >
                        {bytes(st.size)}
                      </span>
                    ) : (
                      '—'
                    ),
                  ]}
                  action={
                    <span className="hrow gap-2">
                      {look.state === 'failed' && canNow ? (
                        <button
                          className="btn sm"
                          onClick={now}
                        >
                          {t('archive.retry')}
                        </button>
                      ) : (
                        <button
                          className="btn ghost sm"
                          disabled={!canNow}
                          onClick={now}
                        >
                          {t('archive.now')}
                        </button>
                      )}
                      <button
                        className={`btn sm${h.connected ? ' ghost' : ''}`}
                        disabled={!st?.at || !!st.running || !!restoring}
                        aria-expanded={pick === h.name}
                        onClick={() => (setOpen(h.name), setPick(pick === h.name ? null : h.name))}
                      >
                        {t('archive.restore')}
                      </button>
                    </span>
                  }
                  body={
                    <>
                      {st?.error && <div className="banner err mono">{st.error}</div>}
                      {h.trees && <div className="banner warn">{t('archive.trees')}</div>}
                      {a?.on && !own && <span className="xs muted">{t('archive.offNote')}</span>}
                      {!h.connected && !viaHub && look.state !== 'off' && (
                        <span className="xs warn">{t('archive.waits', { host: h.name })}</span>
                      )}
                      {!!st?.cleaned?.bytes && (
                        <span className="xs muted">{t('archive.cleaned', { size: bytes(st.cleaned.bytes) })}</span>
                      )}
                      {pick === h.name && (
                        <div className="hrow gap-2 flex-wrap">
                          <b>{t('archive.restoreTo', { from: h.name })}</b>
                          {restoreTargets(state.hosts, h.name, st?.home).map((x) => (
                            <button
                              key={x.name}
                              className="btn sm mono"
                              disabled={!x.ok}
                              title={x.ok ? undefined : x.why}
                              onClick={() => setAsk({ from: h.name, to: x })}
                            >
                              {x.name}
                            </button>
                          ))}
                        </div>
                      )}
                      <Row
                        id={`archive-host-${h.name}`}
                        title={t('archive.hostArchive', { host: h.name })}
                      >
                        <Switch
                          name={`archive-host-${h.name}`}
                          aria-label={t('archive.hostArchive', { host: h.name })}
                          checked={own}
                          onChange={(e) => void setHost(h.name, { on: e.target.checked ? null : false })}
                        />
                      </Row>
                      <div className="vstack">
                        <b>{t('archive.extra')}</b> <span className="xs muted">{t('archive.extraHint')}</span>
                        {paths.map((p) => (
                          <div
                            key={p}
                            className="line-row"
                          >
                            <span className="mono grow">{p}</span>
                            <IconButton
                              icon="x"
                              label={`${t('common.remove')} ${p}`}
                              onClick={() => void setPaths(paths.filter((x) => x !== p))}
                            />
                          </div>
                        ))}
                        <div className="hrow gap-2">
                          <input
                            className="input mono grow"
                            value={add}
                            placeholder={t('archive.extraPlaceholder')}
                            aria-label={t('archive.extra')}
                            onChange={(e) => setAdd(e.target.value)}
                          />
                          <button
                            className="btn sm"
                            disabled={!h.connected}
                            aria-expanded={browse}
                            onClick={() => setBrowse(!browse)}
                          >
                            {t('archive.pick')}
                          </button>
                          <button
                            className="btn solid sm"
                            disabled={!next || had}
                            title={had ? t('archive.had') : undefined}
                            onClick={() =>
                              void setPaths([...paths, next]).then((ok) => ok && (setAdd(''), setBrowse(false)))
                            }
                          >
                            {t('archive.add')}
                          </button>
                        </div>
                        {browse && (
                          <FolderPick
                            call={client.call}
                            host={h.name}
                            q={add}
                            set={setAdd}
                          />
                        )}
                      </div>
                      <HostKeep
                        client={client}
                        h={h}
                        dock={dock}
                        saveDock={save}
                      />
                    </>
                  }
                />
              )
            })}
          </List>
          <Err e={rs.err} />
          {ask && (
            <ConfirmDialog
              text={[ask.to.ask, !!a?.hosts?.[ask.from]?.paths?.length && t('archive.restoreExtra')]
                .filter(Boolean)
                .join(' ')}
              label={t('archive.restoreGo')}
              close={() => (setAsk(null), setPick(null))}
              act={() => restore(ask.from, ask.to.name)}
            />
          )}
        </Sec>
      )}
    </>
  )
}

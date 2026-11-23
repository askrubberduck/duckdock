/** @jsxImportSource react */
// Settings › Archive: dock.json's archive (one page for every host), run by serve on this machine (archive-run.ts), each
// host's last run as serve last sent it. With to "hub", the hub's members read theirs from the hub (archive.status, every
// 10 s while open) and run there (archive.now); the hub itself stays this machine's. Restore to…: a host's archive onto
// another connected host of its home (archive-pick.ts), confirmed first. Checkpoints to origin: each connected host's
// own host settings (settings.get when the page opens or a host connects, and after a change).
import { Fragment, useEffect, useState } from 'react'

import { restoreHost, restoreTargets, type RestoreTarget } from '../client/archive-pick.ts'
import { archiveEvery, archivedHost, archiveSize, archiveStale } from '../client/archive-rule.ts'
import { fmtTime } from '../client/look.ts'
import { dockHub, hubOf, state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { CHECKPOINT_EVERY, type DockSettings, type HostSettings, type Result } from '../protocol.ts'
import { AutoField, Err, Mark, Row, Sec, useSave, type WsClient } from './settings-kit.tsx'
import { shelfOp } from './shared.ts'
import { Seg } from './ui/menu.tsx'
import { ConfirmDialog, Switch } from './ui/ui.tsx'

export function ArchivePage({
  client,
  dock,
  save,
}: {
  client: Pick<WsClient, 'archive' | 'archiveRoot' | 'archiveNow' | 'archiveRestore' | 'removeHost' | 'call' | 'on'>
  dock?: DockSettings
  save: (patch: unknown) => Promise<unknown>
}) {
  const [status, setStatus] = useState(client.archive)
  useEffect(() => {
    const off = client.on((u) => void (u.type === 'archive' && setStatus(u.hosts)))
    return () => void off()
  }, [])
  const [open, setOpen] = useState<string | null>(null)
  const [add, setAdd] = useState('')
  const s = useSave()
  const rs = useSave() // a restore's or a checkpoints switch's error, under the hosts
  const [pick, setPick] = useState<string | null>(null) // the host whose Restore to… lists its targets
  const [ask, setAsk] = useState<{ from: string; to: RestoreTarget } | null>(null)
  const [restoring, setRestoring] = useState<string | null>(null)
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
  const [onHub, setOnHub] = useState<Result<'archive.status'>>()
  const poll = () => (hub ? client.call(hub, 'archive.status', {}).then(setOnHub, () => {}) : Promise.resolve())
  useEffect(() => {
    setOnHub(undefined) // another hub's, or one from before: not shown as this one's
    if (!toHub || !hub) return
    void poll()
    const h = setInterval(poll, 10_000)
    return () => clearInterval(h)
  }, [toHub, hub])
  const [cp, setCp] = useState<Record<string, HostSettings['checkpoints']>>({})
  const loadCp = (host: string) =>
    client.call(host, 'settings.get', {}).then(
      (v) => setCp((m) => ({ ...m, [host]: v.host.checkpoints ?? {} })), // {}: read, off; absent: not read
      () => {},
    )
  const live = state.hosts.filter((h) => h.connected).map((h) => h.name)
  useEffect(() => live.forEach((h) => void loadCp(h)), [live.join()])
  const every = archiveEvery(a)
  const set = (archive: unknown) => s.go(() => save({ archive }))
  const setHost = (host: string, v: unknown) => set({ hosts: { [host]: v } })
  return (
    <>
      <p className="dim">{t('archive.intro')}</p>
      <Row
        id="archive-on"
        title={t('archive.on')}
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
      <Row
        id="archive-to"
        title={t('archive.to')}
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
      <p className="dim small">{t('archive.hubHint')}</p>
      <Sec
        id="archive-dir"
        title={t('archive.dir')}
        className="row"
      >
        {toHub ? (
          <span className="mono">{onHub?.root ?? '…'}</span>
        ) : (
          <AutoField
            label=""
            value={a?.dir ?? ''}
            placeholder={client.archiveRoot()}
            className="mono"
            name="archive-dir"
            hint={t('archive.dirHint')}
            save={(x) => set({ dir: x || null })}
          />
        )}
      </Sec>
      <Sec
        id="archive-every"
        title={t('archive.every')}
        note={t('archive.minutes', { n: every })}
        className="row"
      >
        <AutoField
          label=""
          type="number"
          min={1}
          value={a?.every === undefined ? '' : String(a.every)}
          placeholder="15"
          name="archive-every"
          save={(x) => set({ every: x ? Number(x) : null })}
        />
      </Sec>
      <Sec
        id="archive-clean"
        title={t('archive.clean')}
        note={a?.clean ? t('archive.cleanDays', { n: a.clean }) : t('archive.cleanNote')}
        className="row"
      >
        <AutoField
          label=""
          type="number"
          min={1}
          value={a?.clean === undefined ? '' : String(a.clean)}
          placeholder="—"
          name="archive-clean"
          hint={t('archive.cleanHint')}
          save={(x) => set({ clean: x ? Number(x) : null })}
        />
      </Sec>
      <Sec
        id="archive-hosts"
        title={t('archive.host')}
      >
        <table className="table archive-hosts">
          <thead>
            <tr>
              <th>
                <span className="sr-only">{t('archive.colOn')}</span>
              </th>
              <th>{t('archive.host')}</th>
              <th>{t('archive.last')}</th>
              <th>{t('archive.size')}</th>
              <th>{t('archive.checkpoints')}</th>
              <th>
                <span className="sr-only">{t('archive.colActions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {state.hosts.map((h) => {
              const viaHub = toHub && !!hub && hubOf(h.name) === hub
              const st = viaHub ? onHub?.hosts[h.name] : status[h.name]
              const on = archivedHost(a, h.name)
              const paths = a?.hosts?.[h.name]?.paths ?? []
              const setPaths = (p: string[]) => setHost(h.name, { paths: p.length ? p : null })
              return (
                <Fragment key={h.name}>
                  <tr data-host={h.name}>
                    <td>
                      <Switch
                        aria-label={t('archive.hostOn', { host: h.name })}
                        checked={a?.hosts?.[h.name]?.on ?? true}
                        onChange={(e) => void setHost(h.name, { on: e.target.checked ? null : false })}
                      />
                    </td>
                    <td>
                      <span className={`dot ${h.connected ? 'ok' : 'hollow'}`} />
                      <button
                        className="ghost mono"
                        aria-expanded={open === h.name}
                        onClick={() => (setOpen(open === h.name ? null : h.name), setAdd(''))}
                      >
                        <span aria-hidden="true">{open === h.name ? '▾' : '▸'}</span> {h.name}
                      </button>
                    </td>
                    <td className="dim small">
                      {restoring === h.name
                        ? t('archive.restoring')
                        : st?.running
                          ? t('archive.running')
                          : st?.at
                            ? fmtTime(st.at)
                            : t('archive.never')}
                      {viaHub && ` · ${t('archive.onHub')}`}
                      {h.connected && on && (!viaHub || !!onHub) && !st?.running && archiveStale(a, st) && (
                        <span className="warn small">{` · ${t('archive.stale', { n: 3 * every })}`}</span>
                      )}
                      {h.trees && <span className="warn small">{` · ${t('archive.trees')}`}</span>}
                    </td>
                    <td className="mono small">
                      {st?.size !== undefined && archiveSize(st.size)}
                      {!!st?.cleaned?.bytes && (
                        <span className="dim">{` · ${t('archive.cleaned', { size: archiveSize(st.cleaned.bytes) })}`}</span>
                      )}
                    </td>
                    <td>
                      <label title={t('archive.checkpointsHint', { n: cp[h.name]?.every ?? CHECKPOINT_EVERY })}>
                        <Switch
                          name="checkpoints"
                          aria-label={`${t('archive.checkpoints')} · ${h.name}`}
                          disabled={!h.connected || !cp[h.name]}
                          checked={!!cp[h.name]?.on}
                          onChange={(e) =>
                            void rs.go(() =>
                              client
                                .call(h.name, 'settings.setHost', {
                                  patch: { checkpoints: { on: e.target.checked || null } },
                                })
                                .then(() => loadCp(h.name)),
                            )
                          }
                        />
                      </label>
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          disabled={!(viaHub || h.connected) || !on || !!st?.running}
                          onClick={() =>
                            void s.go(() => {
                              if (!viaHub) return client.archiveNow(h.name)
                              const p = client.call(hub, 'archive.now', { host: h.name })
                              void poll()
                              return p.finally(poll)
                            })
                          }
                        >
                          {t('archive.now')}
                        </button>
                        <button
                          disabled={!st?.at || !!st.running || !!restoring}
                          aria-expanded={pick === h.name}
                          onClick={() => setPick(pick === h.name ? null : h.name)}
                        >
                          {t('archive.restore')}
                        </button>
                      </div>
                    </td>
                  </tr>
                  {(st?.error || pick === h.name || open === h.name) && (
                    <tr>
                      <td />
                      <td colSpan={5}>
                        {st?.error && <div className="err small mono">{st.error}</div>}
                        {pick === h.name && (
                          <div className="secret-row">
                            <b>{t('archive.restoreTo', { from: h.name })}</b>
                            {restoreTargets(state.hosts, h.name, st?.home).map((x) => (
                              <button
                                key={x.name}
                                className="mono"
                                disabled={!x.ok}
                                title={x.ok ? undefined : x.why}
                                onClick={() => setAsk({ from: h.name, to: x })}
                              >
                                {x.name}
                              </button>
                            ))}
                          </div>
                        )}
                        {open === h.name && (
                          <div>
                            <b>{t('archive.paths')}</b>
                            {paths.map((p) => (
                              <div
                                key={p}
                                className="secret-row"
                              >
                                <span className="mono grow">{p}</span>
                                <button
                                  className="sm"
                                  aria-label={`${t('common.remove')} ${p}`}
                                  onClick={() => void setPaths(paths.filter((x) => x !== p))}
                                >
                                  ✕
                                </button>
                              </div>
                            ))}
                            <div className="secret-add">
                              <input
                                className="mono"
                                value={add}
                                placeholder="~/…"
                                aria-label={t('archive.addPath')}
                                onChange={(e) => setAdd(e.target.value)}
                              />
                              <button
                                disabled={!add.trim() || paths.includes(add.trim())}
                                onClick={() => void setPaths([...paths, add.trim()]).then((ok) => ok && setAdd(''))}
                              >
                                {t('archive.addPath')}
                              </button>
                            </div>
                            <p className="dim small">{t('archive.pathsHint')}</p>
                            <div className="banner warn">{t('archive.secrets')}</div>
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
        <Err e={rs.err} />
        {ask && (
          <ConfirmDialog
            text={ask.to.ask}
            label={t('archive.restoreGo')}
            close={() => (setAsk(null), setPick(null))}
            act={() => restore(ask.from, ask.to.name)}
          />
        )}
      </Sec>
    </>
  )
}

/** @jsxImportSource react */
// Settings › Archive: dock.json's archive (one page for every host), run by serve on this machine (archive-run.ts), each
// host's last run as serve last sent it. With to "hub", the hub's members read theirs from the hub (archive.status, every
// 10 s while open) and run there (archive.now); the hub itself stays this machine's. Restore comes later.
import { useEffect, useState } from 'react'

import { archiveEvery, archivedHost, archiveSize, archiveStale } from '../client/archive-rule.ts'
import { fmtTime } from '../client/look.ts'
import { dockHub, hubOf, state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { DockSettings, Result } from '../protocol.ts'
import { AutoField, Err, Mark, Row, Sec, useSave, type WsClient } from './settings-kit.tsx'
import { Seg } from './ui/menu.tsx'
import { Switch } from './ui/ui.tsx'

export function ArchivePage({
  client,
  dock,
  save,
}: {
  client: Pick<WsClient, 'archive' | 'archiveRoot' | 'archiveNow' | 'call' | 'on'>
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
        id="archive-hosts"
        title={t('archive.host')}
        note={t('archive.localOff')}
      >
        {state.hosts.map((h) => {
          const viaHub = toHub && !!hub && hubOf(h.name) === hub
          const st = viaHub ? onHub?.hosts[h.name] : status[h.name]
          const on = archivedHost(a, h.name)
          const paths = a?.hosts?.[h.name]?.paths ?? []
          const setPaths = (p: string[]) => setHost(h.name, { paths: p.length ? p : null })
          return (
            <div key={h.name}>
              <div
                className="secret-row"
                data-host={h.name}
              >
                <Switch
                  aria-label={h.name}
                  checked={a?.hosts?.[h.name]?.on ?? h.name !== 'local'}
                  onChange={(e) =>
                    void setHost(h.name, { on: e.target.checked === (h.name !== 'local') ? null : e.target.checked })
                  }
                />
                <span className={`dot ${h.connected ? 'ok' : 'hollow'}`} />
                <button
                  className="ghost mono"
                  aria-expanded={open === h.name}
                  onClick={() => (setOpen(open === h.name ? null : h.name), setAdd(''))}
                >
                  {h.name}
                </button>
                <span className="dim small grow">
                  {st?.running ? t('archive.running') : st?.at ? fmtTime(st.at) : t('archive.never')}
                  {viaHub && ` · ${t('archive.onHub')}`}
                  {st?.size !== undefined && ` · ${archiveSize(st.size)}`}
                </span>
                {h.connected && on && (!viaHub || !!onHub) && !st?.running && archiveStale(a, st) && (
                  <span className="warn small">{t('archive.stale', { n: 3 * every })}</span>
                )}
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
                  disabled
                  title={t('archive.restoreSoon')}
                >
                  {t('archive.restore')}
                </button>
              </div>
              {st?.error && <div className="err small mono">{st.error}</div>}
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
            </div>
          )
        })}
      </Sec>
    </>
  )
}

/** @jsxImportSource react */
// Settings › Devices (the "remote" lab): the phones that open duckdock over the tailnet (serve --remote, devices.ts), on
// serve's machine. First where it runs: this Mac or one connected host (panel.ts move; what the host lacks listed, then
// nothing moved). Then remote access itself, on or off (remote-cli.ts setRemote), and why it serves no phone while on.
// Add a device: a one-time code (one try, five minutes) with the node's address and a QR of both; the phone types or
// scans it. Then the paired devices, last seen, each revocable (its sockets close at once). The phone's side: pair.tsx.
import { useEffect, useState } from 'react'

import { accessText, deviceWhere } from '../client/look.ts'
import { ago } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { Device } from '../serve/devices.ts'
import type { Moved } from '../serve/panel.ts'
import type { RemoteStatus } from '../serve/remote-cli.ts'
import type { Issued } from '../serve/wire.ts'
import { qr } from './qr.ts'
import { Err, Sec, useLoad, useSave } from './settings-kit.tsx'
import { List, ListRow } from './ui/list.tsx'
import { ConfirmDialog, Empty, Switch } from './ui/ui.tsx'

export type DevicesApi = {
  pair: (name: string) => Promise<Issued>
  list: () => Promise<Device[]>
  revoke: (device: string) => Promise<unknown>
  status: () => Promise<RemoteStatus>
  setOn: (on: boolean) => Promise<RemoteStatus>
  move?: (to: string, onLog?: (s: string) => void) => Promise<Moved>
}

// What the QR carries: the address, the code in the fragment (never sent to the server; pair.tsx reads it).
export const pairUrl = (origin: string, code: string) => `${origin}/#pair=${code}`
const mmss = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`

export function Qr({ text }: { text: string }) {
  const m = qr(text)
  if (!m) return null
  const d = m.flatMap((r, y) => r.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join('')
  return (
    <svg
      className="qr"
      viewBox={`-4 -4 ${m.length + 8} ${m.length + 8}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={t('devices.qr')}
    >
      <path d={d} />
    </svg>
  )
}

// hosts: the connected ones, where the panel may move.
export function DevicesPage({ api, hosts = [] }: { api: DevicesApi; hosts?: string[] }) {
  const [list, err, reload] = useLoad(() => api.list(), [])
  const [st, setSt] = useState<RemoteStatus | null>(null)
  const acc = useSave()
  useEffect(() => void acc.go(() => api.status().then(setSt)), []) // a failure shows in the section
  // On but not serving yet (launchd starting it, tailscale catching up): asked again until it serves or is turned off.
  useEffect(() => {
    if (!st?.on || !st.why) return
    const poll = setInterval(() => void api.status().then(setSt, () => {}), 3000)
    return () => clearInterval(poll)
  }, [st?.on, st?.why])
  const [code, setCode] = useState<(Issued & { at: number }) | null>(null)
  const [name, setName] = useState('iPhone')
  const [now, setNow] = useState(Date.now())
  const [del, setDel] = useState<Device | null>(null)
  const s = useSave()
  const issue = () => s.go(() => api.pair(name).then((c) => (setNow(Date.now()), setCode({ ...c, at: Date.now() }))))
  // While a code waits: the countdown, and the list again so the phone that used it shows (and the code goes). Both
  // stop once it expires.
  useEffect(() => {
    if (!code) return
    const stop = () => (clearInterval(tick), clearInterval(poll))
    const tick = setInterval(() => (setNow(Date.now()), Date.now() >= code.expires && stop()), 1000)
    const poll = setInterval(() => void reload(), 2000)
    return stop
  }, [code])
  useEffect(() => void (code && list?.some((d) => d.created >= code.at) && setCode(null)), [list])
  const left = code ? code.expires - now : 0
  const at = st?.at ?? 'local'
  const mv = useSave()
  const [moving, setMoving] = useState<{ to: string; line?: string; missing?: string[] } | null>(null)
  const move = (to: string) =>
    api.move
    && void mv
      .go(async () => {
        setMoving({ to })
        const r = await api.move!(to, (line) => setMoving((m) => m && { ...m, line }))
        if (r.missing.length) return setMoving({ to, missing: r.missing })
        setMoving(null)
        setSt(r.status!)
        setCode(null)
        await reload()
      })
      .then((ok) => !ok && setMoving(null))
  return (
    <>
      <p className="dim">{t('devices.intro')}</p>
      {api.move && (
        <Sec
          id="where"
          title={t('devices.where')}
        >
          <label className="dim small">
            {t('devices.where.label')}{' '}
            <select
              name="remote-where"
              aria-label={t('devices.where')}
              value={at}
              disabled={!st || mv.busy}
              onChange={(e) => move(e.target.value)}
            >
              {[...new Set(['local', ...hosts, at])].map((h) => (
                <option
                  key={h}
                  value={h}
                >
                  {deviceWhere(h)}
                </option>
              ))}
            </select>
          </label>
          {mv.busy && moving && (
            <p className="dim small">
              <span className="spin" />
              {moving.line ?? t('devices.where.moving', { host: deviceWhere(moving.to) })}
            </p>
          )}
          {moving?.missing && (
            <div
              className="err small"
              role="alert"
            >
              <p>{t('devices.where.missing', { host: deviceWhere(moving.to) })}</p>
              <ul>
                {moving.missing.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="dim small">{t('devices.where.note')}</p>
          <Err e={mv.err} />
        </Sec>
      )}
      <Sec
        id="access"
        title={t('devices.access')}
        head={
          <>
            <span className="grow" />
            <Switch
              name="remote-access"
              aria-label={t('devices.access')}
              checked={!!st?.on}
              disabled={!st || acc.busy}
              onChange={(e) => void acc.go(() => api.setOn(e.target.checked).then(setSt))}
            />
          </>
        }
      >
        {st && <p className="small">{accessText(st)}</p>}
        {st?.on && st.why && <Err e={t('devices.access.why', { why: st.why })} />}
        {st?.on && st.login && (
          <div className="pair">
            <Qr text={st.login} />
            <div className="pair-text">
              <p className="small">{t('devices.access.login')}</p>
              <div className="mono pair-addr">{st.login}</div>
            </div>
          </div>
        )}
        <p className="dim small">{t('devices.access.note')}</p>
        <Err e={acc.err} />
      </Sec>
      {st && !st.on ? (
        <p className="dim small">{t('devices.access.pairOff')}</p>
      ) : (
        <Sec
          id="pair"
          title={t('devices.add')}
          className={code ? 'pair-card on' : 'pair-card'}
        >
          {code ? (
            <div className="pair">
              {code.origin && <Qr text={pairUrl(code.origin, code.code)} />}
              <div className="pair-text">
                <p className="dim small">{t('devices.step')}</p>
                <div className="dim small mono">{t('devices.address')}</div>
                <div className="mono pair-addr">{code.origin ?? t('devices.noAddress')}</div>
                <div className="dim small mono">{t('devices.code')}</div>
                <div
                  className="mono pair-code"
                  aria-label={t('devices.code')}
                >
                  {code.code.slice(0, 4)}-{code.code.slice(4)}
                </div>
                <span className={`badge ${left > 0 ? 'warn' : 'err'}`}>
                  {left > 0 ? t('devices.left', { left: mmss(left) }) : t('devices.expired')}
                </span>
                {code.login && <div className="dim small">{t('devices.login', { login: code.login })}</div>}
              </div>
            </div>
          ) : (
            <p className="dim small">{t('devices.step')}</p>
          )}
          <div className="row-actions">
            <label className="dim small">
              {t('devices.name')}{' '}
              <input
                name="device-name"
                value={name}
                maxLength={64}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <button
              className={code ? '' : 'primary'}
              disabled={s.busy}
              onClick={() => void issue()}
            >
              {t(code ? 'devices.newCode' : 'devices.pair')}
            </button>
          </div>
          <Err e={s.err} />
        </Sec>
      )}
      <Sec
        id="paired"
        title={t('devices.paired')}
      >
        <Err
          e={err}
          retry={reload}
        />
        {list && !list.length && <Empty>{t('devices.none')}</Empty>}
        {!!list?.length && (
          <List
            label={t('devices.paired')}
            cols="minmax(120px, 1fr) minmax(120px, 1fr) minmax(140px, 1.2fr)"
            act="110px"
          >
            {list.map((d) => (
              <ListRow
                key={d.id}
                id={d.id}
                name={d.name}
                cells={[
                  d.name,
                  d.login,
                  (d.seen ? t('devices.seen', { ago: ago(Date.now() - d.seen) }) : t('devices.never'))
                    + (d.push ? ` · ${t('devices.push')}` : ''),
                ]}
                action={
                  <button
                    className="sm danger"
                    aria-label={`${t('devices.revoke')}: ${d.name}`}
                    onClick={() => setDel(d)}
                  >
                    {t('devices.revoke')}
                  </button>
                }
              />
            ))}
          </List>
        )}
        {del && (
          <ConfirmDialog
            text={t('devices.revokeQ', { name: del.name })}
            label={t('devices.revoke')}
            close={() => setDel(null)}
            act={() => s.go(() => api.revoke(del.id).then(reload))}
          />
        )}
      </Sec>
    </>
  )
}

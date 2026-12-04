/** @jsxImportSource react */
// Settings › Remote access (beta): the phones that open duckdock over the tailnet (serve --remote, devices.ts), on
// serve's machine. First access itself, on or off (remote-cli.ts setRemote), its state and where it runs in the head,
// and why it serves no phone while on. Then where it runs: this Mac or one connected host (panel.ts move; what the host
// lacks listed, then nothing moved). Then the connection: the transport, its address and all that is its own (Tailscale:
// the node's sign-in link, the tailnet login a phone needs), read-only, and its address and port in the prefs, editable
// (remote-cli.ts setAddr); another transport would add its fields there. Then the paired devices, last seen, each revocable
// (its sockets close at once), each with its terminals on or off (off until set); Add device in their head makes a one-time code (one try, five minutes) with the node's
// address and a QR of both, and the phone types or scans it. The phone's side: pair.tsx.
import { useEffect, useState } from 'react'

import { useTick } from '../client/clock.ts'
import { accessBadge, deviceWhere } from '../client/look.ts'
import { ago } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { RemoteAddr } from '../serve-schema.ts'
import type { Device } from '../serve/devices.ts'
import type { Moved } from '../serve/panel.ts'
import type { RemoteStatus } from '../serve/remote-cli.ts'
import type { Issued } from '../serve/wire.ts'
import { qr } from './qr.ts'
import { AutoField, Err, Sec, useLoad, useSave } from './settings-kit.tsx'
import { List, ListRow } from './ui/list.tsx'
import { Seg } from './ui/menu.tsx'
import { ConfirmDialog, Empty, Switch } from './ui/ui.tsx'

type DevicesApi = {
  pair: (name: string) => Promise<Issued>
  list: () => Promise<Device[]>
  revoke: (device: string) => Promise<unknown>
  term: (device: string, on: boolean) => Promise<unknown>
  status: () => Promise<RemoteStatus>
  setOn: (on: boolean) => Promise<RemoteStatus>
  addr: (a: RemoteAddr) => Promise<RemoteStatus>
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
  const [del, setDel] = useState<Device | null>(null)
  const s = useSave()
  const issue = () => s.go(() => api.pair(name).then((c) => setCode({ ...c, at: Date.now() })))
  // While a code waits: the countdown on the shared ticker, and the list again so the phone that used it shows (and the
  // code goes). Both stop once it expires.
  useTick(!!code && Date.now() < code.expires, true)
  useEffect(() => {
    if (!code) return
    const poll = setInterval(() => (Date.now() >= code.expires ? clearInterval(poll) : void reload()), 2000)
    return () => clearInterval(poll)
  }, [code])
  useEffect(() => void (code && list?.some((d) => d.created >= code.at) && setCode(null)), [list])
  const left = code ? code.expires - Date.now() : 0
  const at = st?.at ?? 'local'
  const mv = useSave()
  const ad = useSave()
  const addr = (a: RemoteAddr) => ad.go(() => api.addr(a).then(setSt))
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
  const where = [...new Set(['local', ...hosts, at])]
  return (
    <>
      <p className="dim">{t('devices.intro')}</p>
      <Sec
        id="access"
        title={t('devices.access')}
        head={
          <>
            {st && <span className={`badge${st.on ? ' ok' : ''}`}>{accessBadge(st)}</span>}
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
        {st?.on && st.why && <Err e={t('devices.access.why', { why: st.why })} />}
        <p className="dim small">{t('devices.access.note')}</p>
        <Err e={acc.err} />
      </Sec>
      {api.move && (
        <Sec
          id="where"
          title={t('devices.where')}
        >
          <Seg
            name="remote-where"
            label={t('devices.where')}
            value={at}
            options={where.map((h) => ({ value: h, label: deviceWhere(h), disabled: !st || mv.busy }))}
            onChange={(h) => h !== at && move(h)}
          />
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
      {st && (
        <Sec
          id="connection"
          title={t('devices.connection')}
          head={<span className="badge">{t('devices.connection.tailscale')}</span>}
        >
          <div className="mono pair-addr">{st.origin ?? t('devices.noAddress')}</div>
          <p className="dim small">{t('devices.connection.note')}</p>
          <AutoField
            label={t('devices.addr')}
            name="remote-origin"
            value={st.own.origin ?? ''}
            placeholder={st.own.origin ? undefined : st.origin}
            hint={t('devices.addr.hint')}
            save={(x) => addr({ origin: x || null })}
          />
          <AutoField
            label={t('devices.port')}
            name="remote-port"
            inputMode="numeric"
            value={st.own.port === undefined ? '' : String(st.own.port)}
            placeholder="7787"
            hint={t('devices.port.hint')}
            // Not a number: refused here, as JSON would send it as null (unset). The rest the server checks.
            save={(x) =>
              Number.isNaN(Number(x))
                ? ad.go(() => Promise.reject(new Error(t('host.err.port'))))
                : addr({ port: x ? Number(x) : null })
            }
          />
          <Err e={ad.err} />
          {st?.on && st.login && (
            <div className="pair">
              <Qr text={st.login} />
              <div className="pair-text">
                <p className="small">{t('devices.access.login')}</p>
                <div className="mono pair-addr">{st.login}</div>
              </div>
            </div>
          )}
          {code?.login && <p className="dim small">{t('devices.login', { login: code.login })}</p>}
        </Sec>
      )}
      <Sec
        id="paired"
        title={t('devices.paired')}
        className={code ? 'pair-card on' : ''}
        head={
          <>
            <span className="grow" />
            <button
              className="sm primary"
              disabled={!st?.on || s.busy}
              onClick={() => void issue()}
            >
              {t('devices.add')}
            </button>
          </>
        }
      >
        {st && !st.on && <p className="dim small">{t('devices.access.pairOff')}</p>}
        {code && (
          <div className="pair">
            {code.origin && <Qr text={pairUrl(code.origin, code.code)} />}
            <div className="pair-text">
              <p className="dim small">{t('devices.step')}</p>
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
                  disabled={s.busy}
                  onClick={() => void issue()}
                >
                  {t('devices.newCode')}
                </button>
              </div>
            </div>
          </div>
        )}
        <Err e={s.err} />
        <Err
          e={err}
          retry={reload}
        />
        {!!list?.length && <p className="dim small">{t('devices.termNote')}</p>}
        {list && !list.length && <Empty>{t('devices.none')}</Empty>}
        {!!list?.length && (
          <List
            label={t('devices.paired')}
            cols="minmax(120px, 1fr) minmax(120px, 1fr) minmax(140px, 1.2fr) 120px"
            act="112px"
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
                  <label
                    key="term"
                    className="row-actions small"
                  >
                    <Switch
                      name={`device-term-${d.id}`}
                      aria-label={`${t('devices.term')}: ${d.name}`}
                      checked={d.term}
                      disabled={s.busy}
                      onChange={(e) => {
                        const on = e.target.checked
                        void s.go(() => api.term(d.id, on).then(reload))
                      }}
                    />
                    {t('devices.term')}
                  </label>,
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

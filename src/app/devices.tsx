/** @jsxImportSource react */
// Settings › Remote access (beta): the phones that open duckdock over the tailnet (serve --remote, devices.ts), on
// serve's machine, in the order of the human's task. Access: on or off (remote-cli.ts setRemote), where it runs, and
// while on but serving no phone, why and what to do (look.ts notServing). Devices: Add a device makes a one-time code
// (one try, five minutes) with the node's address and a QR of both, the phone types or scans it (pair.tsx); the paired
// ones, last seen, each revocable (its sockets close at once), each with its terminals off until turned on (asked
// first). Advanced, folded: where it runs, this Mac or one connected host (panel.ts move; what the host lacks listed,
// then nothing moved), and its address and port in the prefs (remote-cli.ts setAddr).
import { useEffect, useRef, useState } from 'react'

import { useTick } from '../client/clock.ts'
import { accessBadge, devicePlaces, deviceWhere, notServing } from '../client/look.ts'
import { ago } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { RemoteAddr } from '../serve-schema.ts'
import type { Device } from '../serve/devices.ts'
import type { Moved } from '../serve/panel.ts'
import type { RemoteStatus } from '../serve/remote-cli.ts'
import type { Issued } from '../serve/wire.ts'
import { qr } from './qr.ts'
import { AutoField, ChipFold, Err, Sec, useLoad, useSave } from './settings-kit.tsx'
import { copy } from './tauri.ts'
import { List, ListRow } from './ui/list.tsx'
import { Seg } from './ui/menu.tsx'
import { ConfirmDialog, Empty, IconButton, Switch } from './ui/ui.tsx'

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
// open: a link in the system browser (overlays.tsx sysOpen).
export function DevicesPage({
  api,
  hosts = [],
  open,
}: {
  api: DevicesApi
  hosts?: string[]
  open: (url: string) => void
}) {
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
  const where = devicePlaces(hosts, at)
  const down = st ? notServing(st) : undefined,
    act = down?.act
  // Move to a host: Advanced opens, then its Runs on takes the focus. A move under way or failed, or an address that
  // failed to save, opens it once as it comes; the chevron closes it again.
  const adv = useState(false),
    setAdv = adv[1]
  const trouble = !!moving || !!mv.err || !!ad.err
  useEffect(() => void (trouble && setAdv(true)), [trouble])
  const whereRef = useRef<HTMLDivElement>(null)
  const toWhere = () => {
    setAdv(true)
    requestAnimationFrame(() => {
      whereRef.current?.scrollIntoView({ block: 'nearest' })
      whereRef.current?.querySelector<HTMLElement>('[role=radio]')?.focus()
    })
  }
  const [termAsk, setTermAsk] = useState<Device | null>(null)
  const term = (d: Device, on: boolean) => s.go(() => api.term(d.id, on).then(reload))
  return (
    <>
      <p className="dim">{t('devices.intro')}</p>
      <Sec
        id="access"
        title={t('devices.access')}
        head={
          <>
            {st && <span className={`badge${st.on ? (down ? ' err' : ' ok') : ''}`}>{accessBadge(st, true)}</span>}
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
        {st?.on && (
          <p className="small">
            {t('devices.runsOn', { host: deviceWhere(at) })}
            {at === 'local' && api.move && (
              <>
                {' '}
                <span className="dim">· {t('devices.sleeps')}</span>{' '}
                <button
                  className="link"
                  onClick={toWhere}
                >
                  {t('devices.moveToHost')}
                </button>
              </>
            )}
          </p>
        )}
        {down && (
          <>
            <Err e={down.text} />
            {down.note && <p className="small">{down.note}</p>}
            {down.detail && <p className="dim small mono">{down.detail}</p>}
            {act?.kind === 'qr' && (
              <div className="pair">
                <Qr text={act.url} />
                <div className="pair-text">
                  <div className="mono pair-addr">{act.url}</div>
                </div>
              </div>
            )}
            {act?.kind === 'link' && (
              <p className="small">
                <button
                  className="link"
                  onClick={() => open(act.url)}
                >
                  {act.label}
                </button>
              </p>
            )}
            {act?.kind === 'copy' && (
              <div className="cmd">
                <code className="trunc">{act.text}</code>
                <IconButton
                  icon="copy"
                  label={act.label}
                  onClick={() => void copy(act.text)}
                />
              </div>
            )}
          </>
        )}
        <Err e={acc.err} />
      </Sec>
      <Sec
        id="paired"
        title={t('devices.paired')}
        className={code ? 'pair-card on' : ''}
        head={
          <>
            <span className="grow" />
            <button
              className="sm primary"
              disabled={!st?.on || !!down || s.busy}
              onClick={() => void issue()}
            >
              {t('devices.add')}
            </button>
          </>
        }
      >
        {st && !st.on && <p className="dim small">{t('devices.access.pairOff')}</p>}
        {down && <p className="dim small">{t('devices.pairWait')}</p>}
        {code && (
          <div className="pair">
            {code.origin && <Qr text={pairUrl(code.origin, code.code)} />}
            <div className="pair-text">
              <p className="dim small">
                {code.origin ? t('devices.step', { origin: code.origin }) : t('devices.noAddress')}
              </p>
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
              {code.login && <p className="dim small">{t('devices.login', { login: code.login })}</p>}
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
                      // On asks first, as the TUI does; off at once.
                      onChange={(e) => (e.target.checked ? setTermAsk(d) : void term(d, false))}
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
        {!!list?.length && <p className="dim small">{t('devices.termNote')}</p>}
        {del && (
          <ConfirmDialog
            text={t('devices.revokeQ', { name: del.name })}
            label={t('devices.revoke')}
            close={() => setDel(null)}
            act={() => s.go(() => api.revoke(del.id).then(reload))}
          />
        )}
        {termAsk && (
          <ConfirmDialog
            text={
              <>
                <b>{t('devices.termQ', { name: termAsk.name })}</b>
                <br />
                {t('devices.termNote')}
              </>
            }
            label={t('devices.termOn')}
            close={() => setTermAsk(null)}
            act={() => term(termAsk, true)}
          />
        )}
      </Sec>
      {st && (
        <section className="section">
          <ChipFold
            title={t('devices.advanced')}
            chips={[
              deviceWhere(at),
              ...(st.origin ? [st.origin.replace(/^https:\/\//, '')] : []),
              t('devices.chipPort', { port: st.port }),
            ]}
            fold={adv}
          >
            {api.move && (
              <div ref={whereRef}>
                <p className="small">
                  <b>{t('devices.where')}</b>
                </p>
                <Seg
                  name="remote-where"
                  label={t('devices.where')}
                  value={at}
                  options={where.map((h) => ({ value: h, label: deviceWhere(h), disabled: mv.busy }))}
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
              </div>
            )}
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
            <p className="dim small">{t('devices.access.note')}</p>
            <p className="dim small">{t('devices.connection.note')}</p>
          </ChipFold>
        </section>
      )}
    </>
  )
}

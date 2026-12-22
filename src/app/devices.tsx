/** @jsxImportSource react */
// Settings › Remote access (beta): the phones that open duckdock by a way that is on (serve --remote, devices.ts), on
// serve's machine, in the order of the human's task. Access: on or off (remote-cli.ts setRemote), where it runs, and
// while no phone can be served, why (look.ts panelDown). Ways: each on or off, any number at once, with its own state and
// what to do about it (wayDown, wayDoubt); the own address's fields stand under its row, as it does not work without them. Devices: Add a device makes a one-time code (one device, five minutes) for a way that
// serves, with a QR of its link, the phone types or scans it (pair.tsx, direct.tsx); the paired ones, each with its way, last seen, each revocable (its sockets close at once), each with its terminals off until turned on (asked
// first). Advanced, folded: where it runs, this Mac or one connected host (panel.ts move; what the host lacks listed,
// then nothing moved), and its address and port in the prefs (remote-cli.ts setAddr).
import { Fragment, useEffect, useRef, useState } from 'react'

import { useTick } from '../client/clock.ts'
import { isHttpsOrigin } from '../client/https-origin.ts'
import {
  accessBadge,
  accessTone,
  devicePlaces,
  deviceWhere,
  type Down,
  panelDown,
  proxyTarget,
  proxyTo,
  servingWays,
  wayBadge,
  wayDoubt,
  wayDown,
  wayHint,
  wayName,
  wayOff,
  waysOf,
} from '../client/look.ts'
import type { WayId } from '../client/prefs.ts'
import { useRemoteAccess } from '../client/remote-access.ts'
import { ago } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { RemoteAddr } from '../serve-schema.ts'
import type { Device } from '../serve/devices.ts'
import type { Moved } from '../serve/panel.ts'
import type { RemoteStatus } from '../serve/remote-cli.ts'
import type { Issued } from '../serve/wire.ts'
import { qr } from './qr.ts'
import { AutoField, ChipFold, Err, Row, Sec, useLoad, useSave } from './settings-kit.tsx'
import { copy } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { List, ListRow } from './ui/list.tsx'
import { Seg } from './ui/menu.tsx'
import { ConfirmDialog, Empty, IconButton, Switch } from './ui/ui.tsx'

type DevicesApi = {
  pair: (name: string, way?: WayId) => Promise<Issued>
  list: () => Promise<Device[]>
  revoke: (device: string) => Promise<unknown>
  term: (device: string, on: boolean) => Promise<unknown>
  status: () => Promise<RemoteStatus>
  setOn: (on: boolean) => Promise<RemoteStatus>
  addr: (a: RemoteAddr) => Promise<RemoteStatus>
  way: (way: WayId, on: boolean) => Promise<RemoteStatus>
  move?: (to: string, onLog?: (s: string) => void) => Promise<Moved>
}

// What the QR of a panel before 0.12.0 carries (a later one sends the link): the address, the code in the fragment.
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

// Why nothing is served, and what to do.
function Cause({ down, open }: { down: Down; open: (url: string) => void }) {
  const { act } = down
  return (
    <>
      <Err e={down.text} />
      {down.note && <p>{down.note}</p>}
      {down.detail && <p className="muted mono">{down.detail}</p>}
      {act.kind === 'qr' && (
        <div className="pair">
          <Qr text={act.url} />
          <div className="pair-text">
            <div className="mono pair-addr">{act.url}</div>
          </div>
        </div>
      )}
      {act.kind === 'link' && (
        <p>
          <button
            className="link"
            onClick={() => open(act.url)}
          >
            {act.label}
          </button>
        </p>
      )}
      {act.kind === 'copy' && (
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
  // On but not serving yet (launchd starting it, tailscale catching up): asked again until it serves or is turned off.
  // Only statuses go in: a failure shows in its section.
  const [access, setSt, stale] = useRemoteAccess(api.status, true)
  const st = typeof access === 'string' ? null : access
  const acc = useSave()
  useEffect(() => void acc.go(() => api.status().then(setSt)), [])
  const [code, setCode] = useState<(Issued & { at: number; way: WayId }) | null>(null)
  const [name, setName] = useState('iPhone')
  const [del, setDel] = useState<Device | null>(null)
  const s = useSave()
  // By this way, else the first that serves. A panel before 0.12.0 has one and takes no name of it.
  const issue = (way: WayId = serving[0]!.way) =>
    s.go(() => api.pair(name, st?.ways && way).then((c) => setCode({ ...c, at: Date.now(), way })))
  // While a code waits: the countdown on the shared ticker, and the list again so the phone that used it shows (and the
  // code goes). Both stop once it expires.
  useTick(!!code && Date.now() < code.expires, true)
  useEffect(() => {
    if (!code) return
    const poll = setInterval(() => (Date.now() >= code.expires ? clearInterval(poll) : void reload()), 2000)
    return () => clearInterval(poll)
  }, [code])
  useEffect(() => void (code && list?.some((d) => d.created >= code.at) && setCode(null)), [list])
  const link = code?.link ?? (code?.origin && pairUrl(code.origin, code.code))
  const left = code ? code.expires - Date.now() : 0
  const at = st?.at ?? 'local'
  const mv = useSave()
  const ad = useSave()
  const addr = (a: RemoteAddr) => ad.go(() => api.addr(a).then(setSt)).then((ok) => (ok || stale(), ok))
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
      .then((ok) => !ok && (stale(), setMoving(null)))
  const where = devicePlaces(hosts, at)
  const down = st ? panelDown(st) : undefined,
    ways = st ? waysOf(st) : [],
    serving = st ? servingWays(st) : [],
    isOn = (w: WayId) => ways.some((x) => x.way === w && x.on),
    node = isOn('tailscale') ? ways.find((w) => w.way === 'tailscale')?.origin : undefined
  const px = useSave()
  const proxyAddr = (x: string) =>
    x && !isHttpsOrigin(x)
      ? px.go(() => Promise.reject(new Error(t('devices.proxy.bad'))))
      : px.go(() => api.addr({ proxy: x || null }).then(setSt)).then((ok) => (setCode(null), ok || stale(), ok))
  const wy = useSave()
  const setWay = (w: WayId, on: boolean) => (
    px.reset(),
    void wy.go(() => api.way(w, on).then(setSt)).then((ok) => (setCode(null), ok || stale()))
  )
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
      <p className="muted">{t('devices.intro')}</p>
      <Sec
        id="access"
        title={t('devices.access')}
        head={
          <>
            {st && <span className={`badge ${accessTone(st)}`.trim()}>{accessBadge(st, true)}</span>}
            <span className="grow" />
            <Switch
              name="remote-access"
              aria-label={t('devices.access')}
              checked={!!st?.on}
              disabled={!st || acc.busy}
              onChange={(e) => void acc.go(() => api.setOn(e.target.checked).then(setSt)).then((ok) => ok || stale())}
            />
          </>
        }
      >
        {st?.on && (
          <p>
            {t('devices.runsOn', { host: deviceWhere(at) })}
            {at === 'local' && api.move && (
              <>
                {' '}
                <span className="muted">· {t('devices.sleeps')}</span>{' '}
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
        {down && Cause({ down, open })}
        <Err e={acc.err} />
      </Sec>
      {st?.ways && (
        <Sec
          id="ways"
          title={t('devices.ways')}
        >
          {ways.map((w) => {
            // An address not set yet is no failure: its badge and its field say it.
            const why = w.cause?.kind === 'address' ? undefined : wayDown(st, w),
              doubt = wayDoubt(st, w),
              badge = wayBadge(st, w)
            return (
              <Fragment key={w.way}>
                <Row
                  id={`way-${w.way}`}
                  title={wayName(w.way)}
                  desc={wayHint(w.way)}
                  tag={badge && <span className={`badge ${badge.tone}`.trim()}>{badge.text}</span>}
                  mark={why && w.way !== 'proxy' && Cause({ down: why, open })}
                >
                  <Switch
                    name={`remote-way-${w.way}`}
                    aria-label={wayName(w.way)}
                    checked={w.on}
                    disabled={wy.busy}
                    onChange={(e) => setWay(w.way, e.target.checked)}
                  />
                </Row>
                {w.way === 'proxy' && w.on && (
                  <div>
                    <AutoField
                      label={t('devices.proxy')}
                      name="remote-proxy"
                      inputMode="url"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={st.own.proxy ?? ''}
                      placeholder="https://duck.example.com"
                      hint={t(st.own.proxy ? 'devices.proxy.hint' : 'devices.proxy.first')}
                      save={proxyAddr}
                      undo={px.reset}
                    />
                    <Err e={px.err} />
                    {why && Cause({ down: why, open })}
                    {doubt && (
                      <>
                        <p className="warn">{doubt.text}</p>
                        <p>{doubt.note}</p>
                        {doubt.detail && <p className="muted mono">{doubt.detail}</p>}
                      </>
                    )}
                    <p className="hrow gap-2">
                      <span className="muted">{proxyTo(st)}</span>
                      <span className="mono">{proxyTarget(w)}</span>
                      <IconButton
                        icon="copy"
                        label={t('chat.copy')}
                        onClick={() => void copy(proxyTarget(w))}
                      />
                    </p>
                    <p className="muted">{t('devices.proxy.note')}</p>
                  </div>
                )}
              </Fragment>
            )
          })}
          <Err e={wy.err} />
        </Sec>
      )}
      <Sec
        id="paired"
        title={t('devices.paired')}
        className={code ? 'card on pair-card' : ''}
        head={
          <>
            <span className="grow" />
            <button
              className="btn sm solid"
              disabled={!serving.length || s.busy}
              onClick={() => void issue()}
            >
              {t('devices.add')}
            </button>
          </>
        }
      >
        {st && !st.on && <p className="muted">{t('devices.access.pairOff')}</p>}
        {st?.on && !serving.length && <p className="muted">{t('devices.pairWait')}</p>}
        {code && serving.length > 1 && (
          <Seg
            name="device-way"
            label={t('devices.how')}
            value={code.way}
            options={serving.map((w) => ({ value: w.way, label: wayName(w.way), disabled: s.busy }))}
            onChange={(w) => w !== code.way && void issue(w)}
          />
        )}
        {code && (
          <div className="pair">
            {link && <Qr text={link} />}
            <div className="pair-text">
              <p className="muted">
                {code.way === 'rtc'
                  ? t(link ? 'devices.scan' : 'devices.noDirect')
                  : code.origin
                    ? t(code.way === 'proxy' ? 'devices.stepOwn' : 'devices.step', { origin: code.origin })
                    : t('devices.noAddress')}
              </p>
              {code.way === 'rtc' && link && (
                <button
                  className="btn sm"
                  onClick={() => void copy(link)}
                >
                  <Icon name="copy" /> {t('devices.copyLink')}
                </button>
              )}
              <div className="muted mono">{t('devices.code')}</div>
              <div
                className="mono pair-code"
                aria-label={t('devices.code')}
              >
                {code.code.slice(0, 4)}-{code.code.slice(4)}
              </div>
              <span className={`badge ${left > 0 ? 'warn' : 'err'}`}>
                {left > 0 ? t('devices.left', { left: mmss(left) }) : t('devices.expired')}
              </span>
              {code.login && <p className="muted">{t('devices.login', { login: code.login })}</p>}
              <div className="hrow gap-2">
                <label className="muted">
                  {t('devices.name')}{' '}
                  <input
                    className="input"
                    name="device-name"
                    value={name}
                    maxLength={64}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <button
                  className="btn"
                  disabled={s.busy}
                  onClick={() => void issue(code.way)}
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
                  wayName(d.way),
                  wayOff(st, d.way) ? (
                    <span className="warn">{t('devices.way.off')}</span>
                  ) : (
                    (d.seen ? t('devices.seen', { ago: ago(Date.now() - d.seen) }) : t('devices.never'))
                    + (d.push ? ` · ${t('devices.push')}` : '')
                  ),
                  <label
                    key="term"
                    className="hrow gap-2"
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
                    className="btn sm danger"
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
        {!!list?.length && <p className="muted">{t('devices.termNote')}</p>}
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
              ...(node ? [node.replace(/^https:\/\//, '')] : []),
              t('devices.chipPort', { port: st.port }),
            ]}
            fold={adv}
          >
            {api.move && (
              <div ref={whereRef}>
                <p>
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
                  <p className="muted">
                    <span className="spin" />
                    {moving.line ?? t('devices.where.moving', { host: deviceWhere(moving.to) })}
                  </p>
                )}
                {moving?.missing && (
                  <div
                    className="err"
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
                <p className="muted">{t('devices.where.note')}</p>
                {isOn('proxy') && <p className="muted">{t('devices.proxy.move')}</p>}
                <Err e={mv.err} />
              </div>
            )}
            <AutoField
              label={t(isOn('rtc') ? 'devices.udp' : 'devices.port')}
              name="remote-port"
              inputMode="numeric"
              value={st.own.port === undefined ? '' : String(st.own.port)}
              placeholder="7787"
              hint={t(isOn('rtc') ? 'devices.udp.hint' : 'devices.port.hint')}
              // Not a number: refused here, as JSON would send it as null (unset). The rest the server checks.
              save={(x) =>
                Number.isNaN(Number(x))
                  ? ad.go(() => Promise.reject(new Error(t('host.err.port'))))
                  : addr({ port: x ? Number(x) : null })
              }
            />
            {isOn('rtc') && (
              <AutoField
                label={t('devices.host')}
                name="remote-host"
                value={st.own.host ?? ''}
                placeholder="203.0.113.5"
                hint={t('devices.host.hint')}
                save={(x) => addr({ host: x || null })}
              />
            )}
            {isOn('proxy') && (
              <AutoField
                label={t('devices.proxy.port')}
                name="remote-proxy-port"
                inputMode="numeric"
                value={st.own.proxyPort === undefined ? '' : String(st.own.proxyPort)}
                placeholder={String(ways.find((w) => w.way === 'proxy')?.port ?? '')}
                hint={t('devices.proxy.portHint')}
                save={(x) =>
                  Number.isNaN(Number(x))
                    ? ad.go(() => Promise.reject(new Error(t('host.err.port'))))
                    : addr({ proxyPort: x ? Number(x) : null })
                }
              />
            )}
            {isOn('tailscale') && (
              <AutoField
                label={t('devices.addr')}
                name="remote-origin"
                value={st.own.origin ?? ''}
                placeholder={st.own.origin ? undefined : node}
                hint={t('devices.addr.hint')}
                save={(x) => addr({ origin: x || null })}
              />
            )}
            <Err e={ad.err} />
            <p className="muted">{t('devices.access.note')}</p>
            {isOn('tailscale') && <p className="muted">{t('devices.connection.note')}</p>}
          </ChipFold>
        </section>
      )}
    </>
  )
}

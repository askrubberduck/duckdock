/** @jsxImportSource react */
// Settings › Remote access: the devices that open duckdock through the remote panel (serve --remote, devices.ts), on
// serve's machine. Access: on or off (serve/remote/cli.ts setRemote) and where it runs, this Mac or one connected host (panel.ts
// move, asked first; what the host lacks listed, then nothing moved). Devices: Add a device makes a one-time code (one
// device, five minutes) in a card on the page, with a QR of its link (the device: hosts/pair.tsx, direct.tsx); it goes once a
// device pairs. Each paired one opens to its name, its terminal (asked before it goes on) and Revoke. Connection, folded: the port,
// the own domain, direct access, the external IP and the own relay (serve/remote/cli.ts setAddr), always the same rows; what is wrong with one
// stands under it (look.ts troubles) and opens the fold once.
import { type ReactNode, useEffect, useState } from 'react'

import { useTick } from '../../client/clock.ts'
import { ago } from '../../client/format.ts'
import {
  anywhere,
  devicePlaces,
  deviceWhere,
  type Down,
  moveNote,
  portNote,
  pairNote,
  panelDown,
  servingWays,
  type Trouble,
  troubles,
  wayOff,
} from '../../client/look.ts'
import { typedDomain, typedPort, typedRelay, useRemoteAccess } from '../../client/remote-access.ts'
import { t } from '../../i18n/index.ts'
import type { WayId } from '../../lib/client-choices.ts'
import { bareHost } from '../../lib/https-origin.ts'
import { Duration } from '../../lib/time.ts'
import { RELAY_HOST } from '../../protocol/relay-wire.ts'
import type { RemoteAddr } from '../../schema/serve.ts'
import type { RemoteStatus } from '../../serve/remote/cli.ts'
import type { Device } from '../../serve/remote/devices.ts'
import type { Moved } from '../../serve/remote/panel.ts'
import type { Issued } from '../../serve/wire.ts'
import { qr } from '../qr.ts'
import { AutoField, ChipFold, Err, Row, type Save, Sec, useLoad, useSave } from '../settings/kit.tsx'
import { lab } from '../shared-prefs.ts'
import { copy } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { List, ListRow } from '../ui/list.tsx'
import { Seg } from '../ui/menu.tsx'
import { asked, ConfirmDialog, Empty, IconButton, Switch } from '../ui/ui.tsx'
import { cells } from './pair.tsx'

type Permission = 'term' | 'screen'
type DevicesApi = {
  pair: (way?: WayId) => Promise<Issued>
  list: () => Promise<Device[]>
  rename: (device: string, name: string) => Promise<unknown>
  revoke: (device: string) => Promise<unknown>
  term: (device: string, on: boolean) => Promise<unknown>
  screen: (device: string, on: boolean) => Promise<unknown>
  status: () => Promise<RemoteStatus>
  setOn: (on: boolean) => Promise<RemoteStatus>
  addr: (a: RemoteAddr) => Promise<RemoteStatus>
  move: (to: string, onLog?: (s: string) => void) => Promise<Moved>
}

const mmss = (ms: number) =>
  `${Math.floor(ms / Duration.Minute)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`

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

const LogPath = ({ path }: { path: string }) => (
  <div className="cmd">
    <code className="trunc">{path}</code>
    <IconButton
      icon="copy"
      label={t('menu.copyPath')}
      onClick={() => void copy(path)}
    />
  </div>
)
// Why the panel serves nobody.
const Cause = ({ text, copy: path }: Down) => (
  <>
    <Err e={text} />
    {path && <LogPath path={path} />}
  </>
)
const Troubles = ({ of }: { of: Trouble[] }) =>
  of.map((x) => (
    <div key={x.text}>
      <span
        className={`xs ${x.tone}`}
        role="alert"
      >
        {x.text}
      </span>
      {x.copy && <LogPath path={x.copy} />}
    </div>
  ))

// One of Connection's fields: what is wrong with it stands under its own input.
function ConnField({
  id,
  title,
  desc,
  s,
  children,
  ...field
}: {
  id: string
  title: string
  desc: string
  s: Save
  children?: ReactNode
  value: string
  placeholder: string
  save: (v: string) => Promise<boolean>
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value'>) {
  return (
    <Row
      id={id}
      title={title}
      desc={desc}
    >
      <div className="conn-field">
        <AutoField
          label=""
          aria-label={title}
          autoCapitalize="none"
          spellCheck={false}
          undo={s.reset}
          {...field}
        />
        {s.err && (
          <span
            className="xs err"
            role="alert"
          >
            {s.err}
          </span>
        )}
        {children}
      </div>
    </Row>
  )
}

// hosts: the connected ones, where the panel may move.
export function DevicesPage({ api, hosts = [] }: { api: DevicesApi; hosts?: string[] }) {
  const [list, err, reload] = useLoad(() => api.list(), [])
  // On but not serving yet (launchd starting it): asked again until it serves or is turned off.
  // Only statuses go in: a failure shows in its section.
  const [access, setSt, stale] = useRemoteAccess(api.status, true)
  const st = typeof access === 'string' ? null : access
  const acc = useSave()
  useEffect(() => void acc.go(() => api.status().then(setSt)), [])
  const at = st?.at ?? 'local'
  const down = st ? panelDown(st) : undefined,
    serving = st ? servingWays(st) : [],
    wrong = st ? troubles(st) : [],
    direct = !!st?.ways.some((x) => x.way === 'rtc' && x.on),
    any = st ? anywhere(st) : undefined,
    domain = st?.own.proxy
  const s = useSave()
  const nm = useSave() // apart: a click right after the name must not find its control busy

  // The pending code; shown: its card is open. Closed, the code still pairs a device till it expires.
  const [code, setCode] = useState<(Issued & { at: number; way: WayId }) | null>(null)
  const [shown, setShown] = useState(false)
  const card = shown && st?.on ? code : null
  const issue = (way: WayId = serving[0]!.way) =>
    s.go(() => api.pair(way).then((c) => (setCode({ ...c, at: Date.now(), way }), setShown(true))))
  const add = () => (code && code.expires > Date.now() && code.way === serving[0]?.way ? setShown(true) : void issue())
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

  const mv = useSave()
  const [moveAsk, setMoveAsk] = useState<string | null>(null)
  const [moving, setMoving] = useState<{ to: string; line?: string; missing?: string[] } | null>(null)
  const move = (to: string) =>
    void mv
      .go(async () => {
        setMoving({ to })
        const r = await api.move(to, (line) => setMoving((m) => m && { ...m, line }))
        if (r.missing.length) return setMoving({ to, missing: r.missing })
        setMoving(null)
        setSt(r.status!)
        setCode(null)
        await reload()
      })
      .then((ok) => !ok && (stale(), setMoving(null)))

  // Connection's rows, each with a save of its own. A pending code's link holds the old address: it goes.
  const saves = {
    port: useSave(),
    proxy: useSave(),
    direct: useSave(),
    host: useSave(),
    anywhere: useSave(),
    relay: useSave(),
  }
  const addr = (k: keyof typeof saves, a: () => RemoteAddr) =>
    saves[k].go(async () => setSt(await api.addr(a()))).then((ok) => (ok ? setCode(null) : stale(), ok))
  // A stopped way may be starting: it opens the fold only if it stays so.
  const fold = useState(false)
  const trouble = !wrong.length ? '' : wrong.every((x) => x.copy) ? 'stopped' : 'wrong'
  useEffect(() => {
    if (!trouble) return
    const open = setTimeout(() => fold[1](true), trouble === 'stopped' ? 8000 : 0)
    return () => clearTimeout(open)
  }, [trouble])

  const [del, setDel] = useState<Device | null>(null)
  const [permitAsk, setPermitAsk] = useState<{ d: Device; what: Permission } | null>(null)
  const permit = (d: Device, what: Permission, on: boolean) => s.go(() => api[what](d.id, on).then(reload))
  return (
    <>
      <Sec
        id="access"
        title={t('devices.access')}
        head={
          <>
            {st?.on && !serving.length && <span className="badge err">{t('devices.state.down')}</span>}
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
        {st && !st.on && !list?.length && <p className="muted">{t('devices.off')}</p>}
        {st?.on && (
          <Row
            id="where"
            title={t('devices.where')}
            desc={at === 'local' ? t('devices.where.sleeps') : undefined}
          >
            <Seg
              name="remote-where"
              label={t('devices.where')}
              value={at}
              options={devicePlaces(hosts, at).map((h) => ({ value: h, label: deviceWhere(h), disabled: mv.busy }))}
              onChange={(h) => h !== at && setMoveAsk(h)}
            />
          </Row>
        )}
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
        <Err e={mv.err} />
        {down && Cause(down)}
        <Err e={acc.err} />
        {st && moveAsk && (
          <ConfirmDialog
            text={asked(t('devices.where.q', { host: deviceWhere(moveAsk) }), moveNote(st))}
            label={t('devices.where.move')}
            danger={false}
            close={() => setMoveAsk(null)}
            act={() => move(moveAsk)}
          />
        )}
      </Sec>
      {(st?.on || !!list?.length || err) && (
        <Sec
          id="paired"
          title={t('devices.paired')}
          head={
            <>
              <span className="grow" />
              {!card && (
                <button
                  className="btn sm solid"
                  disabled={!serving.length || s.busy}
                  onClick={add}
                >
                  {t('devices.add')}
                </button>
              )}
            </>
          }
        >
          {st && card && (
            <div className="card on pair-card">
              <div className="dialog-head">
                <b>{t('devices.new')}</b>
                <IconButton
                  icon="x"
                  label={t('settings.close')}
                  onClick={() => setShown(false)}
                />
              </div>
              {left > 0 && card.link ? (
                <div className="pair">
                  <Qr text={card.link} />
                  <div className="pair-text">
                    <p className="muted">{pairNote(st, card.way, card.origin)}</p>
                    {cells(card.code, {
                      label: `${t('devices.code')} ${card.code.slice(0, 4)}-${card.code.slice(4)}`,
                    })}
                    <span className="muted">
                      {t('devices.left')} <span className="mono">{mmss(left)}</span>
                    </span>
                    <div className="hrow gap-3">
                      <button
                        className="btn sm"
                        onClick={() => void copy(card.link!)}
                      >
                        <Icon name="copy" /> {t('devices.copyLink')}
                      </button>
                      {card.way === 'proxy' && serving.some((w) => w.way === 'rtc') && (
                        <button
                          className="link"
                          disabled={s.busy}
                          onClick={() => void issue('rtc')}
                        >
                          {t('devices.viaDirect')}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="hrow gap-3">
                  <span className="muted">{t(left > 0 ? 'devices.noDirect' : 'devices.expired')}</span>
                  <button
                    className="btn sm solid"
                    disabled={!serving.length || s.busy}
                    onClick={() => void issue(serving.some((w) => w.way === card.way) ? card.way : undefined)}
                  >
                    {t('devices.newCode')}
                  </button>
                </div>
              )}
            </div>
          )}
          <Err e={s.err || nm.err} />
          <Err
            e={err}
            retry={reload}
          />
          {list && !list.length && !card && <Empty>{t('devices.none')}</Empty>}
          {!!list?.length && (
            <List
              label={t('devices.paired')}
              cols="minmax(80px, 1fr) minmax(120px, 1.4fr) 88px"
            >
              {list.map((d) => {
                const off = wayOff(st, d.way)
                return (
                  <ListRow
                    key={d.id}
                    id={d.id}
                    name={d.name}
                    cells={[
                      d.name,
                      off ? (
                        <span className="warn">{off}</span>
                      ) : d.seen ? (
                        t('devices.seen', { ago: ago(Date.now() - d.seen) })
                      ) : (
                        t('devices.never')
                      ),
                      [d.term && t('devices.termWord'), d.screen && t('devices.screenWord')].filter(Boolean).join(', '),
                    ]}
                    body={
                      <>
                        <Row
                          id={`device-name-${d.id}`}
                          title={t('devices.name')}
                        >
                          <AutoField
                            label=""
                            aria-label={t('devices.name')}
                            name={`device-name-${d.id}`}
                            maxLength={64}
                            value={d.name}
                            // An empty name is not sent: the field stays marked.
                            save={(x) => (x ? nm.go(() => api.rename(d.id, x).then(reload)) : Promise.resolve(false))}
                          />
                        </Row>
                        {(['term', ...(lab('browser') || d.screen ? (['screen'] as const) : [])] as const).map(
                          (what) => (
                            <Row
                              key={what}
                              id={`device-${what}-${d.id}`}
                              title={t(`devices.${what}`)}
                              desc={t(`devices.${what}Hint`)}
                            >
                              <Switch
                                name={`device-${what}-${d.id}`}
                                aria-label={`${t(`devices.${what}`)}: ${d.name}`}
                                checked={d[what]}
                                disabled={s.busy}
                                // On asks first, as the TUI does; off at once.
                                onChange={(e) =>
                                  e.target.checked ? setPermitAsk({ d, what }) : void permit(d, what, false)
                                }
                              />
                            </Row>
                          ),
                        )}
                        <div className="ls-acts">
                          <span className="grow" />
                          <button
                            className="btn sm danger"
                            aria-label={`${t('devices.revoke')}: ${d.name}`}
                            onClick={() => setDel(d)}
                          >
                            {t('devices.revoke')}
                          </button>
                        </div>
                      </>
                    }
                  />
                )
              })}
            </List>
          )}
          {del && (
            <ConfirmDialog
              text={asked(t('devices.revokeQ', { name: del.name }), t('devices.revokeNote'))}
              label={t('devices.revoke')}
              close={() => setDel(null)}
              act={() => s.go(() => api.revoke(del.id).then(reload))}
            />
          )}
          {permitAsk && (
            <ConfirmDialog
              text={asked(
                t(`devices.${permitAsk.what}Q`, { name: permitAsk.d.name }),
                t(`devices.${permitAsk.what}Note`),
              )}
              label={t('devices.termOn')}
              danger={false}
              close={() => setPermitAsk(null)}
              act={() => permit(permitAsk.d, permitAsk.what, true)}
            />
          )}
        </Sec>
      )}
      {st?.on && !!st.ways.length && (
        <section className="section conn">
          <ChipFold
            title={t('devices.conn')}
            chips={[...(domain ? [bareHost(domain)] : []), ...(any?.on ? [t('devices.anywhere')] : [])]}
            fold={fold}
          >
            {any && (
              <Row
                id="anywhere"
                title={t('devices.anywhere')}
                tag={<span className="lab-tag beta">{t('settings.beta')}</span>}
                desc={any.hint}
              >
                <div className="conn-field">
                  <Switch
                    name="remote-anywhere"
                    aria-label={t('devices.anywhere')}
                    checked={any.on}
                    disabled={!any.able || saves.anywhere.busy}
                    onChange={(e) => void addr('anywhere', () => ({ anywhere: e.target.checked }))}
                  />
                  <Err e={saves.anywhere.err} />
                  <Troubles of={wrong.filter((x) => x.at === 'anywhere')} />
                </div>
              </Row>
            )}
            {any?.on && (
              <ConnField
                id="relay"
                title={t('devices.relay')}
                desc={t('devices.relay.hint')}
                s={saves.relay}
                name="remote-relay"
                inputMode="url"
                value={bareHost(st.own.relay ?? '')}
                placeholder={RELAY_HOST}
                save={(x) => addr('relay', () => typedRelay(x))}
              />
            )}
            <ConnField
              id="port"
              title={t('devices.port')}
              desc={portNote(st)}
              s={saves.port}
              name="remote-port"
              inputMode="numeric"
              value={st.own.port === undefined ? '' : String(st.own.port)}
              placeholder="7787"
              save={(x) => addr('port', () => typedPort(x))}
            >
              <Troubles of={wrong.filter((x) => x.at === 'port')} />
            </ConnField>
            <ConnField
              id="proxy"
              title={t('devices.proxy')}
              desc={t('devices.proxy.hint', { port: st.port })}
              s={saves.proxy}
              name="remote-proxy"
              inputMode="url"
              value={bareHost(domain ?? '')}
              placeholder="duck.example.com"
              save={(x) => addr('proxy', () => typedDomain(x))}
            >
              <Troubles of={wrong.filter((x) => x.at === 'proxy')} />
            </ConnField>
            <Row
              id="direct"
              title={t('devices.way.rtc')}
              desc={t('devices.way.rtcHint')}
            >
              <div className="conn-field">
                <Switch
                  name="remote-direct"
                  aria-label={t('devices.way.rtc')}
                  checked={direct}
                  disabled={!domain || saves.direct.busy}
                  onChange={(e) => void addr('direct', () => ({ direct: e.target.checked }))}
                />
                <Err e={saves.direct.err} />
                <Troubles of={wrong.filter((x) => x.at === 'direct')} />
              </div>
            </Row>
            <ConnField
              id="host"
              title={t('devices.host')}
              desc={t('devices.host.hint', { port: st.port })}
              s={saves.host}
              name="remote-host"
              value={st.own.host ?? ''}
              placeholder={t('devices.host.none')}
              disabled={!direct}
              save={(x) => addr('host', () => ({ host: x || null }))}
            />
          </ChipFold>
        </section>
      )}
    </>
  )
}

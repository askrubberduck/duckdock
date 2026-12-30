import { ago } from '../../client/format.ts'
import {
  anywhere,
  devicePlaces,
  deviceWhere,
  type Down,
  moveNote,
  pairNote,
  panelDown,
  servingWays,
  type Trouble,
  troubles,
  wayOff,
} from '../../client/look.ts'
import { typedDomain, typedPort, typedRelay } from '../../client/remote-access.ts'
import { labOn } from '../../client/scope.ts'
import { msg } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { WayId } from '../../lib/client-choices.ts'
import { bareHost } from '../../lib/https-origin.ts'
import { RELAY_HOST } from '../../protocol/relay-wire.ts'
import { deviceName, type RemoteAddr, remoteAddr } from '../../schema/serve.ts'
import { parse } from '../../schema/settings.ts'
import type { RemoteStatus } from '../../serve/remote/cli.ts'
import type { Device } from '../../serve/remote/devices.ts'
import type { panel } from '../../serve/remote/panel.ts'
import { C } from '../views.tsx'
import { heading, type Item, type Pop, type SetPop } from './pop.ts'

type Moving = { to: string; line?: string; missing?: string[] }
// access, devList: a string is its error.
type DevicesModel = {
  devList: Device[] | string | null
  access: RemoteStatus | string | null
  moving: Moving | null
  remotePanel: ReturnType<typeof panel>
  now: number // the time the rows are built
}
type DevicesActions = {
  clock: () => number // the time a popup opens once a pairing is made
  setPop: SetPop
  setAccess: (s: RemoteStatus | string) => void
  setMoving: (m: Moving | null) => void
  stale: () => void // a failed write: an older poll's answer is dropped
  refreshDevices: () => Promise<unknown>
  connectedHosts: () => string[]
  copyOut: (s: string) => unknown
}

// A text as rows of the 72-wide menu, broken between words: a row that is longer loses its end.
function lines(text: string, fg: string, indent = ''): Item[] {
  const out = ['']
  for (const w of text.split(' ')) {
    const l = out.at(-1)!
    if (l && indent.length + l.length + 1 + w.length > 66) out.push(w)
    else out[out.length - 1] = l ? `${l} ${w}` : w
  }
  return out.map((l) => ({ left: indent + l, right: '', fg }))
}

export function devicesItems(
  { devList, access, moving, remotePanel, now }: DevicesModel,
  { clock, setPop, setAccess, setMoving, stale, refreshDevices, connectedHosts, copyOut }: DevicesActions,
): Item[] {
  if (typeof devList === 'string') return [{ left: devList, right: '', fg: C.err }] // remote.db unreadable: say so, not crash the render
  const list = devList ?? []
  const st = typeof access === 'object' ? access : null,
    at = st?.at ?? 'local',
    serving = st ? servingWays(st) : [],
    direct = !!st?.ways.some((w) => w.way === 'rtc' && w.on)
  // /devices itself under the popups that a row of it opened: its rows are live, a picked device's are not.
  const devicesMenu = (m: Pop | null): Pop => {
    let p = m
    while (p && !(p.k === 'menu' && p.kind === 'devices')) p = p.up ?? null
    return { ...p, k: 'menu', kind: 'devices', q: '', idx: 0 }
  }
  const back = () => setPop(devicesMenu)
  const fail = (e: unknown) => setAccess(msg(e))
  const pair = (st: RemoteStatus, way: WayId) =>
    remotePanel.pair(way).then(
      ({ code, origin, link }) =>
        // Late over ssh: not over a popup opened since; a second code replaces the first, which is dead.
        setPop((m) =>
          !(m?.k === 'menu' ? m.kind === 'devices' : m?.k === 'choose' && m.title === t('devices.new'))
            ? m
            : {
                k: 'choose',
                at: clock(),
                title: t('devices.new'),
                hint: t('tui.pairKeys'),
                opts: link ? { c: () => copyOut(link) } : {},
                text: [
                  t('tui.pairCode', { code: `${code.slice(0, 4)}-${code.slice(4)}` }),
                  ...(link ? [pairNote(st, way, origin), link] : [t('devices.noDirect')]),
                ].join('\n'),
              },
        ),
      fail,
    )
  // Typed into the prompt; empty: unset. Refused, the prompt stays with the reason in place of its hint.
  const prompt = (text: string, note: string, q: string, save: (v: string) => Promise<unknown>) =>
    setPop((m) => ({
      k: 'rename',
      text,
      note,
      q,
      up: devicesMenu(m),
      save: (v) =>
        Promise.resolve()
          .then(() => save(v.trim()))
          .catch((e) => (stale(), setPop((p) => (p?.k === 'rename' ? { ...p, note: msg(e) } : p)))),
    }))
  // Parsed here: the panel's own side trusts it.
  const addr = async (a: RemoteAddr) => setAccess(await remotePanel.addr(parse(remoteAddr, a, 'addr')))
  // Asked first; y does it and goes back to the list.
  const ask = (text: string, act: () => unknown) =>
    setPop((m) => ({ k: 'choose', at: now, up: m ?? undefined, text, opts: { y: () => (act(), back()) } }))
  const pick = (title: string, idx: number, rows: Item[]) =>
    setPop((m) => ({ k: 'menu', kind: 'devicesPick', q: '', idx, title, up: m ?? undefined, rows }))

  const move = (to: string) => {
    setMoving({ to })
    void remotePanel
      .move(to, (line) => setMoving({ to, line }))
      .then(
        (r) => (r.missing.length ? setMoving({ to, missing: r.missing }) : (setMoving(null), void refreshDevices())),
        (e) => (stale(), setMoving({ to, missing: [msg(e)] })),
      )
  }
  const places = devicePlaces(connectedHosts(), at)
  // Every place as a row (the current one marked), picked with the cursor or the filter; then the move asked.
  const pickPlace = (st: RemoteStatus) =>
    pick(
      t('devices.where'),
      places.indexOf(at),
      places.map((h): Item => ({
        left: deviceWhere(h),
        right: h === at ? '✓' : '',
        keep: true,
        run: () =>
          h !== at
          && !(moving && !moving.missing)
          && ask(`${t('devices.where.q', { host: deviceWhere(h) })}\n${moveNote(st)}`, () => move(h)),
      })),
    )
  // term, screen: what the device may open; on asks first
  const permission = (d: Device, what: 'term' | 'screen'): Item => {
    const set = (on: boolean) =>
      void (what === 'term' ? remotePanel.setTerm(d.id, on) : remotePanel.setScreen(d.id, on)).then(
        refreshDevices,
        fail,
      )
    return {
      left: t(`devices.${what}`),
      right: d[what] ? t('tui.on') : t('tui.off'),
      keep: true,
      run: () =>
        d[what]
          ? (set(false), back())
          : ask(`${t(`devices.${what}Q`, { name: d.name })}\n${t(`devices.${what}Note`)}`, () => set(true)),
    }
  }
  const pickDevice = (d: Device) =>
    pick(d.name, 0, [
      {
        left: t('devices.name'),
        right: d.name,
        keep: true,
        run: () =>
          prompt(t('devices.name'), '', d.name, async (v) => {
            await remotePanel.rename(d.id, parse(deviceName, v, t('devices.name')))
            await refreshDevices()
          }),
      },
      permission(d, 'term'),
      ...(labOn('browser') || d.screen ? [permission(d, 'screen')] : []),
      {
        left: t('devices.revoke'),
        right: '',
        fg: C.err,
        keep: true,
        run: () =>
          ask(`${t('devices.revokeQ', { name: d.name })}\n${t('devices.revokeNote')}`, () =>
            remotePanel.revoke(d.id).then(refreshDevices, fail),
          ),
      },
    ])

  // What is wrong; a path to look at copies.
  const cause = ({ text, copy }: Down, fg = C.err): Item[] => [
    ...lines(text, fg, '  '),
    ...(copy ? [{ left: `  ${copy}`, right: t('menu.copyPath'), keep: true, run: () => copyOut(copy) }] : []),
  ]
  const wrong = st ? troubles(st) : [],
    wrongAt = (k: Trouble['at']) => wrong.filter((x) => x.at === k).flatMap((x) => cause(x, C[x.tone]))
  const down = st ? panelDown(st) : undefined,
    any = st?.on ? anywhere(st) : undefined
  const anywhereRows: Item[] = any
    ? [
        {
          left: `${t('devices.anywhere')} · ${t('settings.beta')}`,
          right: t(any.on ? 'tui.on' : 'tui.off'),
          ...(any.able ? { keep: true, run: () => void addr({ anywhere: !any.on }).catch(fail) } : { fg: C.dim }),
        },
        ...(any.on ? [] : lines(any.hint, C.dim, '  ')),
        ...wrongAt('anywhere'),
      ]
    : []
  const accessRows: Item[] = [
    {
      left: t('devices.access'),
      right: !st?.on ? t('tui.off') : serving.length ? t('tui.on') : t('devices.state.down'),
      keep: true,
      run: () => void remotePanel.setOn(!st?.on).then(setAccess, fail),
    },
    ...(typeof access === 'string' ? [{ left: access, right: '', fg: C.err }] : []),
    ...(down ? cause(down) : []),
    ...(st && !st.on && !list.length ? lines(t('devices.off'), C.dim) : []),
    ...(st?.on ? [{ left: t('devices.where'), right: deviceWhere(at), keep: true, run: () => pickPlace(st) }] : []),
    ...(moving && !moving.missing
      ? [{ left: moving.line ?? t('devices.where.moving', { host: deviceWhere(moving.to) }), right: '', fg: C.dim }]
      : []),
    ...(moving?.missing
      ? [
          { left: t('devices.where.missing', { host: deviceWhere(moving.to) }), right: '', fg: C.err },
          ...moving.missing.map((x): Item => ({ left: `  ${x}`, right: '', fg: C.err })),
        ]
      : []),
  ]
  const devices: Item[] =
    st?.on || list.length
      ? [
          heading(t('devices.paired')),
          // The first way is the domain's once it is set; the other one is named.
          ...serving.map(({ way }, i): Item => ({
            left: `+ ${t(i ? 'devices.viaDirect' : 'devices.add')}`,
            right: '',
            keep: true,
            run: () => void pair(st!, way),
          })),
          ...list.map((d): Item => ({
            left: d.name,
            right: [
              d.term && t('devices.termWord'),
              d.screen && t('devices.screenWord'),
              wayOff(st, d.way) ?? (d.seen ? t('devices.seen', { ago: ago(now - d.seen) }) : t('devices.never')),
            ]
              .filter(Boolean)
              .join(' · '),
            keep: true,
            run: () => pickDevice(d),
          })),
          ...(list.length ? [] : [{ left: t('devices.none'), right: '', fg: C.dim }]),
        ]
      : []
  const conn: Item[] =
    st?.on && st.ways.length
      ? [
          heading(t('devices.conn')),
          ...anywhereRows,
          ...(any?.on
            ? [
                {
                  left: t('devices.relay'),
                  right: bareHost(st.own.relay ?? RELAY_HOST),
                  keep: true,
                  run: () =>
                    prompt(t('devices.relay'), t('devices.relay.hint'), bareHost(st.own.relay ?? ''), (v) =>
                      addr(typedRelay(v)),
                    ),
                },
              ]
            : []),
          {
            left: t('devices.port'),
            right: String(st.port),
            keep: true,
            run: () =>
              prompt(
                t('devices.port'),
                t('devices.port.hint'),
                st.own.port === undefined ? '' : String(st.own.port),
                (v) => addr(typedPort(v)),
              ),
          },
          ...wrongAt('port'),
          {
            left: t('devices.proxy'),
            right: bareHost(st.own.proxy ?? ''),
            keep: true,
            run: () =>
              prompt(
                t('devices.proxy'),
                t('devices.proxy.hint', { port: st.port }),
                bareHost(st.own.proxy ?? ''),
                (v) => addr(typedDomain(v)),
              ),
          },
          ...wrongAt('proxy'),
          // Without a domain it is the only way: always on.
          st.own.proxy
            ? {
                left: t('devices.way.rtc'),
                right: t(direct ? 'tui.on' : 'tui.off'),
                keep: true,
                run: () => void addr({ direct: !direct }).catch(fail),
              }
            : { left: t('devices.way.rtc'), right: t('tui.on'), fg: C.dim },
          ...wrongAt('direct'),
          direct
            ? {
                left: t('devices.host'),
                right: st.own.host ?? t('devices.host.none'),
                keep: true,
                run: () =>
                  prompt(t('devices.host'), t('devices.host.hint', { port: st.port }), st.own.host ?? '', (v) =>
                    addr({ host: v || null }),
                  ),
              }
            : { left: t('devices.host'), right: st.own.host ?? t('devices.host.none'), fg: C.dim },
        ]
      : []
  return [...accessRows, ...devices, ...conn]
}

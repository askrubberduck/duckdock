import { isHttpsOrigin } from '../../client/https-origin.ts'
import {
  accessBadge,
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
  wayName,
  wayOff,
  waysOf,
} from '../../client/look.ts'
import type { WayId } from '../../client/prefs.ts'
import { ago, msg } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { type RemoteAddr, remoteAddr } from '../../serve-schema.ts'
import type { Device } from '../../serve/devices.ts'
import type { panel } from '../../serve/panel.ts'
import type { RemoteStatus } from '../../serve/remote-cli.ts'
import { parse } from '../../settings-schema.ts'
import { C } from '../views.tsx'
import { heading, type Item, type SetPop } from './pop.ts'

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
  openLink: (url: string) => unknown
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
  { clock, setPop, setAccess, setMoving, stale, refreshDevices, connectedHosts, openLink, copyOut }: DevicesActions,
): Item[] {
  if (typeof devList === 'string') return [{ left: devList, right: '', fg: C.err }] // remote.db unreadable: say so, not crash the render
  const list = devList ?? []
  const pair = (name: string, way?: WayId) =>
    remotePanel.pair(name, way).then(
      ({ code, origin, link }) =>
        setPop({
          k: 'choose',
          at: clock(),
          title: t('devices.add'),
          hint: t('tui.devicesClose'),
          opts: way === 'rtc' && link ? { c: () => copyOut(link) } : {},
          text: [
            t('tui.pairCode', { code: `${code.slice(0, 4)}-${code.slice(4)}` }),
            ...(way === 'rtc'
              ? link
                ? [t('tui.pairLink'), link]
                : [t('devices.noDirect')]
              : [origin ? t('tui.pairAt', { origin }) : t('devices.noAddress')]),
          ].join('\n'),
        }),
      (e) => setAccess(msg(e)),
    )
  const st = typeof access === 'object' ? access : null,
    at = st?.at ?? 'local'
  const toggle = () => void remotePanel.setOn(!st?.on).then(setAccess, (e) => setAccess(msg(e)))
  const setTerm = (d: Device, on: boolean) =>
    remotePanel.setTerm(d.id, on).then(refreshDevices, (e) => setAccess(msg(e)))
  // The address or the port typed into the prompt; empty: unset. Parsed here: the panel's own side trusts it. Refused,
  // the prompt stays with the reason in place of its hint.
  const edit = (text: string, note: string, q: string, a: (v: string) => RemoteAddr) =>
    setPop((m) => ({
      k: 'rename',
      text,
      note,
      q,
      up: m ?? undefined,
      save: (v) =>
        Promise.resolve()
          .then(() => remotePanel.addr(parse(remoteAddr, a(v.trim()), 'addr')))
          .then(setAccess, (e) => (stale(), setPop((p) => (p?.k === 'rename' ? { ...p, note: msg(e) } : p)))),
    }))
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
  const pickPlace = () =>
    setPop((m) => ({
      k: 'menu',
      kind: 'wherePick',
      q: '',
      idx: places.indexOf(at),
      title: t('devices.where'),
      up: m ?? undefined,
      rows: places.map((h): Item => ({
        left: deviceWhere(h),
        right: h === at ? '✓' : '',
        keep: true,
        run: () =>
          h !== at
          && !(moving && !moving.missing)
          && setPop((m) => ({
            k: 'choose',
            at: now,
            up: m ?? undefined,
            text: t('tui.whereQ', { host: deviceWhere(h) }),
            opts: { y: () => (move(h), setPop({ k: 'menu', kind: 'devices', q: '', idx: 0 })) },
          })),
      })),
    }))
  // Why nothing is served, and its act as a row (a link opens, a command or a path copies). No QR here.
  const cause = (down?: Down): Item[] => {
    if (!down) return []
    const { act } = down
    return [
      ...lines(down.text, C.err),
      ...(down.note ? lines(down.note, C.dim) : []),
      ...(down.detail ? [{ left: `  ${down.detail}`, right: '', fg: C.dim }] : []),
      ...(act.kind === 'link' || act.kind === 'qr'
        ? [
            {
              left: `  ${act.url}`,
              right: act.kind === 'link' ? act.label : '',
              keep: true,
              run: () => openLink(act.url),
            },
          ]
        : act.kind === 'copy'
          ? [{ left: `  ${act.text}`, right: act.label, keep: true, run: () => copyOut(act.text) }]
          : []),
    ]
  }
  const down = st ? panelDown(st) : undefined,
    all = st ? waysOf(st) : [],
    serving = st ? servingWays(st) : [],
    isOn = (w: WayId) => all.some((x) => x.way === w && x.on)
  // A panel before 0.12.0 has the tailnet alone: its cause, no switch.
  const ways: Item[] = st
    ? [
        ...(st.ways ? [heading(t('devices.ways'))] : []),
        ...all.flatMap((w): Item[] => {
          const why = w.cause?.kind === 'address' ? undefined : wayDown(st, w),
            doubt = wayDoubt(st, w)
          return [
            ...(st.ways
              ? [
                  {
                    left: wayName(w.way),
                    right: wayBadge(st, w)?.text ?? t(w.on ? 'tui.on' : 'tui.off'),
                    keep: true,
                    run: () => void remotePanel.setWay(w.way, !w.on).then(setAccess, (e) => setAccess(msg(e))),
                  },
                ]
              : []),
            ...cause(why),
            ...(doubt
              ? [
                  ...lines(doubt.text, C.warn),
                  ...lines(doubt.note!, C.dim),
                  ...(doubt.detail ? [{ left: `  ${doubt.detail}`, right: '', fg: C.dim }] : []),
                ]
              : []),
            ...(w.way === 'proxy' && w.on
              ? [
                  {
                    left: `  ${t('devices.proxy')}`,
                    right: st.own.proxy ?? '',
                    keep: true,
                    run: () =>
                      edit(
                        t('devices.proxy'),
                        t(st.own.proxy ? 'devices.proxy.hint' : 'devices.proxy.first'),
                        st.own.proxy ?? '',
                        (v) => {
                          if (v && !isHttpsOrigin(v)) throw new Error(t('devices.proxy.bad'))
                          return { proxy: v || null }
                        },
                      ),
                  },
                  {
                    left: `  ${proxyTo(st)} ${proxyTarget(w)}`,
                    right: t('chat.copy'),
                    keep: true,
                    run: () => copyOut(proxyTarget(w)),
                  },
                  ...lines(t('devices.proxy.note'), C.dim, '  '),
                ]
              : []),
          ]
        }),
      ]
    : []
  const devices: Item[] = [
    heading(t('devices.paired')),
    ...(!st?.on
      ? [{ left: t('devices.access.pairOff'), right: '', fg: C.dim }]
      : !serving.length
        ? [{ left: t('devices.pairWait'), right: '', fg: C.dim }]
        : serving.map(({ way }): Item => ({
            left: `+ ${t('devices.add')}`,
            right: serving.length > 1 ? wayName(way) : '',
            keep: true,
            run: () =>
              setPop((m) => ({
                k: 'rename',
                text: t('devices.name'),
                q: 'iPhone',
                up: m ?? undefined,
                save: async (v) => void (await pair(v, st.ways && way)),
              })),
          }))),
    ...(list.length
      ? list.flatMap((d): Item[] => [
          {
            left: `${d.name}  ${wayName(d.way)}${d.push ? `  ${t('devices.push')}` : ''}`,
            right: wayOff(st, d.way)
              ? t('devices.way.off')
              : d.seen
                ? t('devices.seen', { ago: ago(now - d.seen) })
                : t('devices.never'),
            keep: true,
            run: () =>
              setPop((m) => ({
                k: 'choose',
                at: now,
                up: m ?? undefined,
                text: t('devices.revokeQ', { name: d.name }),
                opts: {
                  y: () =>
                    void remotePanel
                      .revoke(d.id)
                      .then(refreshDevices, (e) => setAccess(msg(e)))
                      .then(() => setPop({ k: 'menu', kind: 'devices', q: '', idx: 0 })),
                },
              })),
          },
          {
            left: `  ${t('devices.term')}`,
            right: d.term ? t('tui.on') : t('tui.off'),
            keep: true,
            run: () =>
              d.term
                ? void setTerm(d, false)
                : setPop((m) => ({
                    k: 'choose',
                    at: now,
                    up: m ?? undefined,
                    text: `${t('devices.term')}: ${d.name}\n${t('devices.termNote')}`,
                    opts: {
                      y: () => void setTerm(d, true).then(() => setPop({ k: 'menu', kind: 'devices', q: '', idx: 0 })),
                    },
                  })),
          },
        ])
      : [{ left: t('devices.none'), right: '', fg: C.dim }]),
  ]
  const advanced: Item[] = [
    heading(t('devices.advanced')),
    { left: t('devices.where'), right: deviceWhere(at), keep: true, run: pickPlace },
    ...(moving && !moving.missing
      ? [{ left: moving.line ?? t('devices.where.moving', { host: deviceWhere(moving.to) }), right: '', fg: C.dim }]
      : []),
    ...(moving?.missing
      ? [
          { left: t('devices.where.missing', { host: deviceWhere(moving.to) }), right: '', fg: C.err },
          ...moving.missing.map((x): Item => ({ left: `  ${x}`, right: '', fg: C.err })),
        ]
      : []),
    ...(st
      ? [
          {
            left: t(isOn('rtc') ? 'devices.udp' : 'devices.port'),
            right: st.own.port === undefined ? t('devices.auto') : String(st.own.port),
            keep: true,
            run: () =>
              edit(
                t(isOn('rtc') ? 'devices.udp' : 'devices.port'),
                t(isOn('rtc') ? 'devices.udp.hint' : 'devices.port.hint'),
                st.own.port === undefined ? '' : String(st.own.port),
                (v) => ({ port: v ? Number(v) : null }),
              ),
          },
          ...(isOn('rtc')
            ? [
                {
                  left: t('devices.host'),
                  right: st.own.host ?? '',
                  keep: true,
                  run: () =>
                    edit(t('devices.host'), t('devices.host.hint'), st.own.host ?? '', (v) => ({ host: v || null })),
                },
              ]
            : []),
          ...(isOn('proxy')
            ? [
                {
                  left: t('devices.proxy.port'),
                  right: st.own.proxyPort === undefined ? t('devices.auto') : String(st.own.proxyPort),
                  keep: true,
                  run: () =>
                    edit(
                      t('devices.proxy.port'),
                      t('devices.proxy.portHint'),
                      st.own.proxyPort === undefined ? '' : String(st.own.proxyPort),
                      (v) => ({ proxyPort: v ? Number(v) : null }),
                    ),
                },
              ]
            : []),
          ...(isOn('tailscale')
            ? [
                {
                  left: t('devices.addr'),
                  right: st.own.origin ?? t('devices.auto'),
                  keep: true,
                  run: () =>
                    edit(t('devices.addr'), t('devices.addr.hint'), st.own.origin ?? '', (v) => ({
                      origin: v || null,
                    })),
                },
              ]
            : []),
        ]
      : []),
  ]
  return [
    { left: t('devices.access'), right: st ? accessBadge(st) : t('tui.off'), keep: true, run: toggle },
    ...(typeof access === 'string' ? [{ left: access, right: '', fg: C.err }] : []),
    ...cause(down),
    ...ways,
    ...devices,
    ...advanced,
  ]
}

/** @jsxImportSource react */
// The static page (app.duckdock.dev, scripts/page.ts): the app for a machine it connects to directly, over WebRTC
// (client/rtc-socket.ts). Its link (#p=, the machine's QR) carries the addresses, the certificate's fingerprint and a
// pairing code; the machine is kept with its token, which goes to that fingerprint alone. From another network the
// meeting service (serve/remote/relay-wire.ts) leads to it, while access from there is on. The page knows one machine.
// Each release's app is under /v/<version>/, the newest at / too: the page moves to the one its machine runs, so the
// two always speak the same version. Code never comes from a machine.
import type { ReactNode } from 'react'
import { useEffect, useState } from 'react'

import { clock, dayText } from '../client/look.ts'
import { askMachine, Away, type Machine, rtcSocket, type Why } from '../client/rtc-socket.ts'
import { createWsClient } from '../client/ws.ts'
import { t } from '../i18n/index.ts'
import { VERSION } from '../protocol.ts'
import { RELAY_HOST } from '../serve/remote/relay-wire.ts'
import { readInvite } from '../serve/remote/rtc-wire.ts'
import type { WsClient } from './app-types.ts'
import { deviceName, Facts, Hero, isIPad, Pair, type Who } from './hosts/pair.tsx'
import { unsubscribed } from './settings/app.tsx'
import { copy } from './tauri.ts'
import { Icon } from './ui/icons.tsx'

type Known = Machine & { token: string /* '': revoked */; name: string; version: string }
const KNOWN = 'duckdock.machine'
const SEEN = 'duckdock.invites' // the address's links acted on: a Home Screen icon opens with its own forever
const release = (version: string) => version.split('+')[0]!
const OWN = release(VERSION)
const older = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) < 0

const known = (): Known | undefined => {
  try {
    return JSON.parse(localStorage.getItem(KNOWN) ?? 'null') ?? undefined
  } catch {
    return undefined
  }
}
const keep = (k: Known) => localStorage.setItem(KNOWN, JSON.stringify(k))
const linkIn = (text: string) => /#p=([\w-]+)/.exec(text)?.[1]
// An iPhone's Safari and the app on its Home Screen keep their data apart: a code spent in one pairs nothing in the other.
const inSafari = () =>
  (/iPhone|iPod/.test(navigator.userAgent) || isIPad()) && !matchMedia('(display-mode: standalone)').matches

const Screen = ({ children, dock }: { children: ReactNode; dock?: ReactNode }) => (
  <div className="pair-screen">
    <main>{children}</main>
    <div className="pair-dock">{dock}</div>
  </div>
)
const Btn = ({ act, solid, children }: { act: () => void; solid?: boolean; children: ReactNode }) => (
  <button
    className={`btn${solid ? ' solid' : ''}`}
    onClick={act}
  >
    {children}
  </button>
)
const TONE = { x: 'err', key: 'err', clock: 'warn', phone: 'muted', refresh: 'muted', server: 'muted' } as const
const glyph = (name: keyof typeof TONE) => (
  <span className={TONE[name]}>
    <Icon name={name} />
  </span>
)

// A line on the launch splash, which stays till a screen of its own takes the page.
const Connecting = () => (
  <p
    className="splash-note muted"
    role="status"
  >
    <span className="spin" />
    {t('direct.connecting')}
  </p>
)
// Reads the link from the clipboard: the QR opens Safari, never the app on the Home Screen.
function Paste({ take, solid }: { take: (link: string) => void; solid?: boolean }) {
  const [bad, setBad] = useState(false)
  const paste = () =>
    navigator.clipboard.readText().then(
      (s) => {
        const link = linkIn(s)
        link && readInvite(link) ? take(link) : setBad(true)
      },
      () => setBad(true),
    )
  return (
    <>
      {bad && <div className="err">{t('direct.noLink')}</div>}
      <Btn
        solid={solid}
        act={() => void paste()}
      >
        {t(solid ? 'direct.pasteFirst' : 'direct.paste')}
      </Btn>
    </>
  )
}
// Why there is no way to the machine, and what to do. on: it was on the meeting service when it last answered. paste: a
// new link may help.
type Trouble = {
  glyph: 'x' | 'key' | 'clock'
  title: string
  note: string
  rows?: [string, string][]
  foot?: string
  paste?: boolean
}
function trouble(why: Why | undefined, on: boolean, name: string): Trouble {
  const vpn: [string, string] = [t('direct.need'), t('direct.awayDo')]
  if (why?.why === 'refused') return { glyph: 'key', title: t('direct.refused'), note: t('direct.refusedNote') }
  if (why?.why === 'limit' && why.limit.of !== 'off') {
    const { limit: l } = why,
      today = new Date(l.until).toDateString() === new Date().toDateString()
    return l.of === 'day'
      ? {
          glyph: 'clock',
          title: t('direct.day'),
          note: t('direct.dayNote', { gb: l.gb }),
          rows: [[t('direct.back'), t(today ? 'direct.today' : 'direct.tomorrow', { time: clock(l.until) })], vpn],
        }
      : {
          glyph: 'clock',
          title: t('direct.month'),
          note: t('direct.monthNote'),
          rows: [[t('direct.back'), dayText(l.until)], vpn],
        }
  }
  // Without a network of its own the phone cannot blame the service.
  if (on && why && navigator.onLine !== false)
    return why.why === 'absent'
      ? {
          glyph: 'x',
          title: t('direct.absent'),
          note: t('direct.absentNote', { name }),
          rows: [
            [t('direct.asleep'), t('direct.asleepDo')],
            [t('direct.often'), t('direct.oftenDo')],
          ],
          foot: t('direct.oftenWhere'),
        }
      : { glyph: 'x', title: t('direct.service'), note: t('direct.serviceNote', { name }), rows: [vpn] }
  return {
    glyph: 'x',
    title: t('direct.off'),
    note: t('direct.offNote', { name }),
    rows: [
      [t('direct.asleep'), t('direct.asleepDo')],
      [t('direct.away'), t('direct.awayDo')],
      [t('direct.moved'), t('direct.movedDo')],
    ],
    foot: t(on ? 'direct.where' : 'direct.anywhere'),
    paste: true,
  }
}
function Offline({
  why,
  on,
  name = t('direct.theComputer'),
  retry,
  take,
  code,
}: {
  why?: Why
  on: boolean
  name?: string
  retry: () => void
  take: (link: string) => void
  code: () => void // refused: pair anew
}) {
  // The phone woke, or its network is back.
  useEffect(() => {
    const on = () => void (document.hidden || retry())
    document.addEventListener('visibilitychange', on)
    addEventListener('online', on)
    return () => (document.removeEventListener('visibilitychange', on), removeEventListener('online', on))
  }, [])
  const x = trouble(why, on, name),
    refused = why?.why === 'refused'
  return (
    <Screen
      dock={
        <>
          {refused && (
            <Btn
              solid
              act={code}
            >
              {t('direct.code')}
            </Btn>
          )}
          <Btn
            solid={!refused}
            act={retry}
          >
            {t('pair.retry')}
          </Btn>
          {x.paste && <Paste take={take} />}
        </>
      }
    >
      <Hero
        icon={glyph(x.glyph)}
        title={x.title}
        note={x.note}
      />
      {x.rows && <Facts rows={x.rows} />}
      {x.foot && <p className="xs muted">{x.foot}</p>}
    </Screen>
  )
}
const reason = (e: unknown) => (e instanceof Away ? e.reason : undefined)

// boot: the app over a client whose socket is up. up: each time it opens, the first one too.
export function directBoot(
  render: (el: ReactNode) => void,
  boot: (client: WsClient) => void,
  up: (client: WsClient) => void,
) {
  let stay = false, // in Safari, as the human chose
    turn = 0 // the attempt on screen: an answer to an earlier one is late
  void navigator.serviceWorker?.register('/sw.js', { scope: '/' }).catch(() => {})

  // Where the app of this version is. moved: this page goes there. here: it is that one, or as near as there is.
  async function place(version: string): Promise<'moved' | 'here' | { oldest: string }> {
    if (version === OWN || location.pathname.startsWith(`/v/${version}/`)) return 'here'
    const versions = await fetch('/versions.json', { cache: 'no-cache' }).then(
      (r) => (r.ok ? (r.json() as Promise<string[]>) : []),
      () => [] as string[],
    )
    if (versions.includes(version)) {
      location.replace(`/v/${version}/${location.search}${location.hash}`)
      return 'moved'
    }
    const oldest = versions.at(-1)
    return oldest && older(version, oldest) ? { oldest } : 'here'
  }
  const tooOld = (k: Known, oldest: string) =>
    render(
      <Screen
        dock={
          <Btn
            solid
            act={() => void go(k)}
          >
            {t('pair.retry')}
          </Btn>
        }
      >
        <Hero
          icon={glyph('refresh')}
          title={t('direct.old')}
          note={t('direct.oldNote')}
        />
        <Facts
          rows={[
            [t('pair.mac'), k.name],
            [t('direct.its'), k.version],
            [t('direct.needs'), t('direct.orNewer', { v: oldest })],
          ]}
        />
      </Screen>,
    )

  // code: a fresh link's, for a machine that has revoked this device.
  async function go(k: Known, code?: string): Promise<void> {
    const own = ++turn
    if (!k.token) return pair({ ...k, code }, k.name, true)
    render(<Connecting />)
    // By the version it had last time: most often still its own, so one connection does.
    const at = await place(k.version)
    if (at === 'moved' || own !== turn) return
    let last = k,
      booted = false,
      why: Why | undefined
    // Another tab may have paired since, with this machine or another: what it stored stays.
    const stored = () => {
      const x = known()
      return x?.fingerprint === k.fingerprint && x.token === k.token
    }
    const pairs = () =>
      askMachine(last, { op: 'who', token: k.token }).then(
        (r) => r.op !== 'who' || r.status !== 200 || !!(r.body as Who).paired,
      )
    const revoked = () => {
      c.disconnect()
      if (!stored()) return location.reload()
      keep({ ...last, token: '' })
      void pair({ ...last, code: booted ? undefined : code }, k.name, true) // used up, once the app was open
    }
    const c: WsClient = createWsClient(k.name, {
      token: k.token,
      socket: () => {
        why = undefined
        return rtcSocket(
          last,
          k.token,
          (now) => {
            const was = last.version
            last = { ...last, addrs: now.addrs, port: now.port, relay: now.relay, version: release(now.version) }
            if (stored()) keep(last)
            if (booted && last.version !== was) location.reload() // updated while this page was open
          },
          (x) => {
            why = x
            // The machine's no, or a used up limit, by the service. Loaded anew, the page says so, and keeps its token: the
            // service may lie.
            if (booted && (x?.why === 'refused' || (x?.why === 'limit' && x.limit.of !== 'off')))
              (c.disconnect(), location.reload())
          },
        )
      },
      revoked,
      // Asked only once the app is open, and when the machine itself was reached: else the screen says why.
      paired: () => (booted && !why ? pairs() : Promise.resolve(true)),
      up: () => up(c),
    })
    try {
      await c.ready
    } catch {
      c.disconnect()
      if (own !== turn) return
      render(
        <Offline
          why={why}
          on={!!k.relay}
          name={k.name}
          retry={() => void go(last, code)}
          take={take}
          code={() => void pair({ ...last, code }, k.name, true)}
        />,
      )
      // It answers, and only refuses the token.
      if (!why && !(await pairs().catch(() => true)) && own === turn) revoked()
      return
    }
    if (own !== turn) return c.disconnect()
    if (at === 'here' && last.version === k.version) {
      booted = true
      return boot(c) // at once: the machine's first frames follow, and are not sent again
    }
    c.disconnect()
    if (last.version !== k.version) return go(last, code) // placed anew
    if (typeof at === 'object') tooOld(last, at.oldest)
  }

  async function pair(m: Machine & { code?: string }, name?: string, revoked = false) {
    const own = ++turn
    if (inSafari() && !stay && !revoked)
      return render(
        <Screen
          dock={
            <>
              <div className="muted">{t('direct.installHint')}</div>
              <Btn act={() => ((stay = true), void pair(m))}>{t('direct.stay')}</Btn>
            </>
          }
        >
          <Hero
            icon={glyph('phone')}
            title={t('direct.install')}
            note={t('direct.installNote')}
          />
          <Facts
            rows={[
              ['1', t('direct.install1')],
              ['2', t('direct.install2')],
              ['3', t('direct.install3')],
            ]}
          />
          <p className="xs muted">
            {t('direct.installed')}{' '}
            <button
              className="link"
              onClick={() => void copy(location.href)}
            >
              {t('direct.copyLink')}
            </button>{' '}
            {t('direct.pasteThere')}
          </p>
        </Screen>,
      )
    render(<Connecting />)
    let why: Why | undefined
    const r = await askMachine(m, { op: 'who' }).catch((e) => void (why = reason(e)))
    if (own !== turn) return
    if (r?.op !== 'who' || r.status !== 200)
      return render(
        <Offline
          why={why}
          on={!!m.relay}
          name={name}
          retry={() => void pair(m, name, revoked)}
          take={take}
          code={() => void pair(m, name, revoked)}
        />,
      )
    const w = r.body as Who
    render(
      <Pair
        key={m.code}
        direct
        who={w}
        init={revoked && !m.code ? 'revoked' : 'code'}
        code={m.code}
        post={async (code) => {
          const x = await askMachine(m, { op: 'pair', code, name: deviceName() })
          if (x.op !== 'pair') throw new Error('no answer')
          return { ok: x.status === 200, status: x.status, json: async () => x.body }
        }}
        keep={(token) => {
          // The push subscription is one per page, made for the machine it leaves.
          if (known() && known()!.fingerprint !== m.fingerprint) void unsubscribed().catch(() => {})
          keep({
            fingerprint: m.fingerprint,
            port: m.port,
            addrs: m.addrs,
            relay: m.relay,
            token,
            name: w.node ?? '',
            version: release(r.version),
          })
        }}
        // Loaded anew: the app's state is one per page, and an earlier client may have filled it.
        open={() => location.reload()}
        again={() => void pair(m, name, revoked)}
      />,
    )
  }

  // Another machine than the one it knows: asked, as a stranger's link would take the page over to theirs.
  async function another(m: Machine & { code: string }, k: Known) {
    const own = ++turn
    render(<Connecting />)
    const r = await askMachine(m, { op: 'who' }).catch(() => undefined)
    if (own !== turn) return
    const name = r?.op === 'who' ? (r.body as Who | null)?.node : undefined
    render(
      <Screen
        dock={
          <>
            {name && (
              <Btn
                solid
                act={() => void pair(m, name)}
              >
                {t('direct.goTo', { name })}
              </Btn>
            )}
            {!name && (
              <Btn
                solid
                act={() => void another(m, k)}
              >
                {t('pair.retry')}
              </Btn>
            )}
            <Btn act={() => void go(k)}>{t('direct.stayOn', { name: k.name })}</Btn>
          </>
        }
      >
        <Hero
          icon={glyph('server')}
          title={t('direct.other')}
          note={t('direct.otherNote')}
        />
        <Facts
          rows={[
            [t('direct.now'), k.name],
            [t('direct.linked'), name ?? t('direct.silent')],
          ]}
        />
        <p className="xs muted">{t('direct.forgets', { name: k.name })}</p>
      </Screen>,
    )
  }

  function take(link: string) {
    const m = readInvite(link)
    if (!m) return
    const k = known()
    if (!k) return void pair(m)
    if (k.fingerprint !== m.fingerprint) return void another(m, k)
    // A link names only a service of the human's own.
    const moved = { ...k, addrs: m.addrs, port: m.port, relay: m.relay ?? (k.relay && RELAY_HOST) }
    keep(moved)
    void go(moved, m.code)
  }

  // A link put into an open page's address loads nothing by itself.
  addEventListener('hashchange', () => linkIn(location.hash) && location.reload())
  const link = linkIn(location.hash),
    k = known(),
    m = link ? readInvite(link) : undefined,
    seen = (localStorage.getItem(SEEN) ?? '').split(' ')
  if (link && m && (!k || !seen.includes(link))) {
    localStorage.setItem(SEEN, [link, ...seen.filter((x) => x !== link)].slice(0, 20).join(' '))
    take(link)
  } else if (k) void go(k)
  else
    render(
      <Screen
        dock={
          <Paste
            solid
            take={take}
          />
        }
      >
        <Hero
          title={t('pair.title')}
          note={t('direct.scan')}
        />
      </Screen>,
    )
}

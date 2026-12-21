/** @jsxImportSource react */
// The static page (app.duckdock.dev, scripts/page.ts): the app for a machine it connects to directly, over WebRTC
// (client/rtc-socket.ts). Its link (#p=, the machine's QR) carries the addresses, the certificate's fingerprint and a
// pairing code; the machine is kept with its token, which goes to that fingerprint alone. The page knows one machine.
// Each release's app is under /v/<version>/, the newest at / too: the page moves to the one its machine runs, so the
// two always speak the same version. Code never comes from a machine.
import type { ReactNode } from 'react'
import { useEffect, useState } from 'react'

import { askMachine, type Machine, rtcSocket } from '../client/rtc-socket.ts'
import { createWsClient } from '../client/ws.ts'
import { t } from '../i18n/index.ts'
import { VERSION } from '../protocol.ts'
import { readInvite } from '../serve/rtc-wire.ts'
import type { WsClient } from './app-types.ts'
import { Facts, Hero, Pair, type Who } from './pair.tsx'
import { unsubscribed } from './settings-app.tsx'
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
// An iPad says it is a Mac.
const inSafari = () =>
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1))
  && !matchMedia('(display-mode: standalone)').matches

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
const glyph = (name: 'x' | 'phone' | 'refresh' | 'server') => (
  <span className={name === 'x' ? 'err' : 'muted'}>
    <Icon name={name} />
  </span>
)

// After 300 ms: most connections take less, and the splash stays till then.
function Connecting() {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const tm = setTimeout(setOn, 300, true)
    return () => clearTimeout(tm)
  }, [])
  return on ? (
    <Screen>
      <Hero
        icon={<span className="spin" />}
        title={t('direct.connecting')}
        note={t('direct.connectingNote')}
      />
    </Screen>
  ) : null
}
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
const Offline = ({ name, retry, take }: { name?: string; retry: () => void; take: (link: string) => void }) => {
  // The phone woke, or its network is back.
  useEffect(() => {
    const on = () => void (document.hidden || retry())
    document.addEventListener('visibilitychange', on)
    addEventListener('online', on)
    return () => (document.removeEventListener('visibilitychange', on), removeEventListener('online', on))
  }, [])
  return (
    <Screen
      dock={
        <>
          <Btn
            solid
            act={retry}
          >
            {t('pair.retry')}
          </Btn>
          <Paste take={take} />
        </>
      }
    >
      <Hero
        icon={glyph('x')}
        title={t('direct.off')}
        note={t('direct.offNote', { name: name ?? t('direct.theComputer') })}
      />
      <Facts
        rows={[
          [t('direct.asleep'), t('direct.asleepDo')],
          [t('direct.away'), t('direct.awayDo')],
          [t('direct.moved'), t('direct.movedDo')],
        ]}
      />
      <p className="xs muted">{t('direct.where')}</p>
    </Screen>
  )
}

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
      booted = false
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
    const c: WsClient = createWsClient(`${k.name} (WebRTC)`, {
      token: k.token,
      socket: () =>
        rtcSocket(last, k.token, (now) => {
          const was = last.version
          last = { ...last, addrs: now.addrs, port: now.port, version: release(now.version) }
          if (stored()) keep(last)
          if (booted && last.version !== was) location.reload() // updated while this page was open
        }),
      revoked,
      paired: pairs,
      up: () => up(c),
    })
    try {
      await c.ready
    } catch {
      c.disconnect()
      if (own !== turn) return
      render(
        <Offline
          name={k.name}
          retry={() => void go(last, code)}
          take={take}
        />,
      )
      // It answers, and only refuses the token.
      if (!(await pairs().catch(() => true)) && own === turn) revoked()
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
    const r = await askMachine(m, { op: 'who' }).catch(() => undefined)
    if (own !== turn) return
    if (r?.op !== 'who' || r.status !== 200)
      return render(
        <Offline
          name={name}
          retry={() => void pair(m, name, revoked)}
          take={take}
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
          const x = await askMachine(m, { op: 'pair', code })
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
    const moved = { ...k, addrs: m.addrs, port: m.port }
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

/** @jsxImportSource react */
// The page's start: a socket to serve (a paired device's, else the desktop's), the window's listeners, and App rendered.
import type { ComponentType } from 'react'
import { useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'

import { connect, flushSeen, msg } from '../client/store.ts'
import { createWsClient } from '../client/ws.ts'
import { t } from '../i18n/index.ts'
import { Duration } from '../lib/time.ts'
import type { WsClient } from './app-types.ts'
import { directBoot } from './direct.tsx'
import { remoteBoot, stillPairs } from './hosts/pair.tsx'
import { imeKey } from './keys.ts'
import { phoneDoc, useDevice } from './phone/phone.tsx'
import { pushAgain } from './settings/app.tsx'
import { syncLoadout } from './shared-prefs.ts'
import { startShared } from './shared.ts'
import { endpoint, isDirect, isRemote } from './tauri.ts'
import { fitPlaceholders } from './ui/placeholder.ts'
import { Boundary } from './ui/ui.tsx'

export function startApp(App: ComponentType<{ client: WsClient }>) {
  const root = createRoot(document.getElementById('root')!)
  fitPlaceholders()
  const boot = (client: WsClient) => {
    client.ready.catch(() => client.reconnect()) // serve not up yet: keep retrying
    void startShared(client).then((seen) => connect(client, seen)) // the seen seqs from serve's state.db
    addEventListener('pagehide', flushSeen) // also fires on close and reload
    // Hidden, the window keeps its events (approval notifications; tauri.conf.json throttles, never suspends) but no
    // spinner or pulse runs.
    const hidden = () => document.documentElement.toggleAttribute('data-hidden', document.hidden)
    document.addEventListener('visibilitychange', hidden)
    // Whether this page has the human: a device's, visible (serve/remote/push.ts); the desktop's, input in its window
    // (client/here.ts), told once a minute.
    let told = 0
    const here = () => {
      told = Date.now()
      void client.here(isRemote ? !document.hidden : document.hasFocus()).catch(() => {})
    }
    client.on((u) => void (u.type === 'hosts' && !u.host && client.connected() && here())) // each connect
    document.addEventListener('visibilitychange', here)
    if (!isRemote) {
      addEventListener('focus', here)
      addEventListener('blur', here)
      for (const e of ['keydown', 'pointermove', 'wheel'])
        addEventListener(e, () => void (Date.now() - told > Duration.Minute && here()), {
          capture: true,
          passive: true,
        })
    }
    // The desktop's WKWebView hands an Esc the page left alone to the window, whose cancelOperation leaves native full
    // screen. So the page takes every Esc, after its own handlers: a bubble listener added while the event is in its
    // capture phase runs after every other (settings and the factory skip a prevented Esc). An IME's Esc and a search
    // field's clear keep theirs. A propagation stopped before it leaves it for the next key, which only removes it.
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape' || imeKey(e)) return
        const last = (x: KeyboardEvent) => {
          window.removeEventListener('keydown', last)
          const search = e.target instanceof HTMLInputElement && e.target.type === 'search' && e.target.value
          if (x === e && !search) e.preventDefault()
        }
        window.addEventListener('keydown', last)
      },
      true,
    )
    syncLoadout(client, isRemote ? () => void pushAgain(client.push).catch(() => {}) : undefined)
    root.render(
      <Boundary>
        <App client={client} />
      </Boundary>,
    )
  }
  // Served by serve --remote at the human's own address (https; the desktop's webview and dev pages are not): a paired device's
  // socket on this origin, else the pairing screen (hosts/pair.tsx).
  // The pairing screen keeps the phone's page state as App does (phoneDoc: the keyboard leaves its button in sight).
  function PhonePage({ children }: { children: React.ReactNode }) {
    const device = useDevice()
    useLayoutEffect(() => phoneDoc(device), [device])
    return children
  }
  const remote = (revoked = false) =>
    void remoteBoot(
      (el) => root.render(<PhonePage>{el}</PhonePage>),
      (token) => {
        // the push phrase's language told again on every connect: one picked while the socket was down, or a browser's
        // own under "auto", reaches serve once it is back
        const c = createWsClient(`wss://${location.host}/ws`, {
          token,
          revoked: () => remote(true),
          paired: () => stillPairs(token),
          up: () => void pushAgain(c.push).catch(() => {}),
        })
        boot(c)
      },
      revoked,
    )
  if (isDirect)
    directBoot(
      (el) => root.render(<PhonePage>{el}</PhonePage>),
      boot,
      (c) => void pushAgain(c.push).catch(() => {}),
    )
  else if (isRemote) remote()
  else
    endpoint().then(
      ({ port, token }) => boot(createWsClient(`ws://127.0.0.1:${port}/?token=${token}`)),
      (e) => root.render(<div className="pad err">{t('err.serve', { err: msg(e) })}</div>),
    )
}

/** @jsxImportSource react */
// A workspace's screen in its main-area tab (acts/tabs.ts openScreen): a page in the host's Chrome, live. active: its tab
// shows; a hidden one holds no stream, and the host keeps the page for a while.
import { useEffect, useRef, useState } from 'react'

import { msg } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import {
  isKind,
  type ProjectId,
  SCREEN_SIZES,
  type ScreenSizeName,
  type ScreenState,
  type WorkspaceId,
} from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { isPhone, touch } from './phone.tsx'
import { useEcho } from './screen-echo.tsx'
import { barAddress, screenInput, shortAddress, webAddress } from './screen-input.ts'
import { type Player, screenPlayer } from './screen-player.ts'
import { copy, isRemote } from './tauri.ts'
import { Icon } from './ui/icons.tsx'
import { Chip, MenuButton } from './ui/menu.tsx'
import { asked, ConfirmDialog, Empty, IconButton, Loading } from './ui/ui.tsx'

// url: the page to go to; a new object for each ask, taken once.
export type ScreenAsk = { url?: string }
const taken = new WeakSet<ScreenAsk>()

// This device's own kind: a page of that kind takes the tab's size.
const ownSize = (): ScreenSizeName => (isPhone() ? 'phone' : touch() ? 'tablet' : 'computer')
const side = (n: number) => Math.min(Math.max(Math.round(n), 200), 2560) // hostd's limits (params-screen-schema.ts)
const RESIZE_MS = 200

const INSTALL: Record<string, string> = {
  'linux-x64':
    'curl -fLO https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb && sudo apt install ./google-chrome-stable_current_amd64.deb',
  'darwin-arm64': 'brew install --cask google-chrome',
  'darwin-x64': 'brew install --cask google-chrome',
}

export function ScreenPane({
  client,
  host,
  project,
  workspace,
  ask,
  active,
  ports,
  named,
}: {
  client: WsClient
  host: string
  project: ProjectId
  workspace: WorkspaceId
  ask: ScreenAsk
  active: boolean
  ports: string[] // what listens in the workspace, as addresses on its host
  named: (at: string) => void // the page's short address, for the tab
}) {
  const box = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    keys = useRef<HTMLTextAreaElement>(null),
    player = useRef<Player>(null),
    up = useRef(false), // the stream takes input
    page = useRef('') // the last one: a hostd that started anew does not know it
  const [own] = useState(ownSize)
  const [state, setState] = useState<ScreenState>(),
    [phase, setPhase] = useState<'opening' | 'open' | 'cut'>('opening'),
    [error, setError] = useState<unknown>(),
    [tries, setTries] = useState(0),
    [size, setSize] = useState<ScreenSizeName>(own),
    [typed, setTyped] = useState<string>(), // the address as edited; undefined: the page's
    [bad, setBad] = useState(false),
    [agent, setAgent] = useState(false), // it has the screen now
    [clearing, setClearing] = useState(false), // the profile: asked
    [platform, setPlatform] = useState(''),
    [room, setRoom] = useState({ width: 0, height: 0 })
  const echo = useEcho(state?.field ?? '', own !== 'computer')
  const cur = useRef({ size, platform, ask })
  cur.current = { size, platform, ask }

  const look = () => {
    const s = cur.current.size,
      el = box.current!
    return s === own
      ? { width: side(el.clientWidth), height: side(el.clientHeight), touch: own !== 'computer' }
      : SCREEN_SIZES[s]
  }
  const open = (url: string) => player.current?.input({ do: 'open', url })
  const openAsk = () => {
    const { ask } = cur.current
    if (!ask.url || taken.has(ask) || !up.current) return
    taken.add(ask)
    page.current = ask.url
    open(ask.url)
  }

  useEffect(() => {
    let on = true
    client.call(host, 'host.info', {}).then(
      (i) => on && setPlatform(i.platform),
      () => {}, // no install command then
    )
    return () => void (on = false)
  }, [host])

  useEffect(() => {
    if (!active) return
    setError(undefined)
    setPhase('opening')
    let fresh = true, // before the first state of a connection
      asked: ReturnType<typeof look> | undefined
    const p = screenPlayer({
      client,
      host,
      canvas: canvas.current!,
      look: () => ({ workspace, ...(asked = look()) }),
      finger: own !== 'computer',
      state: (s) => {
        if (fresh && !s.url && page.current) open(page.current)
        fresh = false
        page.current = s.url || page.current
        setState(s)
      },
      agent: (a) => {
        setAgent(!!a)
        const c = canvas.current!.getBoundingClientRect(),
          b = box.current!.getBoundingClientRect(),
          k = c.width / (p.state?.width ?? c.width)
        if (a?.at) echo.acted(c.left - b.left + a.at.x * k, c.top - b.top + a.at.y * k)
      },
      drew: echo.drew,
      open: () => {
        up.current = true
        setPhase('open')
        const now = look() // it may have changed while the stream opened
        if (now.width !== asked!.width || now.height !== asked!.height) p.input({ do: 'size', ...now })
        openAsk()
      },
      cut: () => ((up.current = false), (fresh = true), setAgent(false), setPhase('cut')),
      fail: setError,
    })
    player.current = p
    const input = screenInput({
      box: canvas.current!,
      keys: keys.current!,
      mac: () => cur.current.platform.startsWith('darwin'),
      state: () => p.state,
      send: p.input,
      scroll: p.scroll,
      touched: (e) => {
        const r = box.current!.getBoundingClientRect()
        echo.touched(e.clientX - r.left, e.clientY - r.top)
      },
      typed: echo.typed,
    })
    // The tab's room: the picture fits it, and a computer's page takes its size once a drag rests.
    let timer: ReturnType<typeof setTimeout> | undefined,
      had = ''
    const ro = new ResizeObserver(() => {
      const el = box.current!
      if (!el.offsetWidth) return
      setRoom({ width: el.clientWidth, height: el.clientHeight })
      const now = `${el.clientWidth}x${el.clientHeight}`
      if (had && had !== now) {
        clearTimeout(timer)
        timer = setTimeout(
          () => up.current && cur.current.size === own && p.input({ do: 'size', ...look() }),
          RESIZE_MS,
        )
      }
      had = now
    })
    ro.observe(box.current!)
    return () => {
      clearTimeout(timer)
      ro.disconnect()
      input()
      p.close()
      up.current = false
      player.current = null
    }
  }, [active, host, workspace, tries])
  useEffect(openAsk, [ask])

  const url = state?.url ?? ''
  useEffect(() => {
    setTyped(undefined)
    setBad(false)
    named(shortAddress(url))
  }, [url])

  const pick = (s: ScreenSizeName) => {
    setSize(s)
    cur.current.size = s
    player.current?.input({ do: 'size', ...look() })
  }
  const go = (to: 'back' | 'forward' | 'reload') => player.current?.input({ do: 'go', to })
  const sizeHint = (s: ScreenSizeName) =>
    s === own ? t('screen.asTab') : `${SCREEN_SIZES[s].width}×${SCREEN_SIZES[s].height}`
  const live = phase === 'open' && !error
  const fit = state && Math.min(1, room.width / state.width, room.height / state.height)
  return (
    <div
      className="screen"
      style={active ? undefined : { display: 'none' }}
    >
      <form
        className="panel-head"
        onSubmit={(e) => {
          e.preventDefault()
          const to = webAddress(typed ?? url)
          setBad(!to)
          if (!to) return
          open(to)
          keys.current?.focus()
        }}
      >
        <IconButton
          icon="arrowLeft"
          label={t('screen.back')}
          disabled={!live || !state?.back}
          onClick={() => go('back')}
        />
        <IconButton
          icon="arrowLeft"
          className="flip"
          label={t('screen.forward')}
          disabled={!live || !state?.forward}
          onClick={() => go('forward')}
        />
        <IconButton
          icon="refresh"
          label={t('screen.reload')}
          disabled={!live || !url}
          onClick={() => go('reload')}
        />
        <input
          className="input mono grow"
          aria-label={t('screen.address')}
          placeholder={t('screen.address')}
          aria-invalid={bad}
          title={bad ? t('screen.badAddress') : undefined}
          autoComplete="off"
          spellCheck={false}
          disabled={!live}
          value={typed ?? (own === 'phone' ? barAddress(url) : url)}
          onChange={(e) => (setTyped(e.target.value), setBad(false))}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setTyped(undefined), setBad(false))}
        />
        <Chip<ScreenSizeName>
          title={t('screen.size')}
          value={size}
          options={[
            { value: 'computer', label: t('screen.computer'), hint: sizeHint('computer') },
            { value: 'tablet', label: t('screen.tablet'), hint: sizeHint('tablet') },
            { value: 'phone', label: t('screen.phone'), hint: sizeHint('phone') },
          ]}
          onChange={pick}
        />
        {own !== 'computer' && (
          <IconButton
            icon="keyboard"
            label={t('screen.keyboard')}
            className={state?.field ? 'on' : undefined}
            disabled={!live || !url}
            onClick={() => keys.current?.focus({ preventScroll: true })}
          />
        )}
        {!isRemote && (
          <MenuButton
            className="icon"
            label={t('menu.more')}
            items={() => [{ label: t('screen.clear'), danger: true, act: () => setClearing(true) }]}
          >
            <Icon name="more" />
          </MenuButton>
        )}
      </form>
      {clearing && (
        <ConfirmDialog
          text={asked(t('screen.clearQ'), t('screen.clearNote'))}
          label={t('screen.clear')}
          close={() => setClearing(false)}
          act={() => client.call(host, 'screen.clear', { project }).catch(setError)}
        />
      )}
      <div
        ref={box}
        className="screen-room"
      >
        <canvas
          ref={canvas}
          hidden={!url || !!error}
          role="img"
          aria-label={state?.title || t('tab.screen')}
          style={state && fit ? { width: state.width * fit, height: state.height * fit } : undefined}
        />
        {(bad || (phase === 'cut' && !error)) && (
          <div
            className={`screen-say banner ${bad ? 'err' : 'warn'}`}
            role="status"
          >
            {t(bad ? 'screen.badAddress' : 'screen.reconnecting')}
          </div>
        )}
        {echo.view}
        {agent && live && (
          <div
            className="screen-agent"
            role="status"
          >
            {t('screen.agent')}
            <button
              type="button"
              className="btn"
              onClick={() => player.current?.input({ do: 'take' })}
            >
              {t('screen.take')}
            </button>
          </div>
        )}
        <textarea
          ref={keys}
          className="screen-keys"
          aria-label={t('screen.keys')}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
        />
        {error ? (
          <Fails
            error={error}
            install={INSTALL[platform]}
            retry={() => setTries((n) => n + 1)}
          />
        ) : phase === 'opening' ? (
          <Loading />
        ) : !url ? (
          <div className="screen-note">
            <Empty>{t(ports.length ? 'screen.pick' : 'screen.start')}</Empty>
            {ports.map((p) => (
              <button
                key={p}
                type="button"
                className="btn"
                onClick={() => open(p)}
              >
                {shortAddress(p)}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}

// The screen does not open: what the host lacks and the command for it, else the error itself.
function Fails({ error, install, retry }: { error: unknown; install?: string; retry: () => void }) {
  const need = isKind(error, 'browser') ? 'browser' : isKind(error, 'sandbox') ? 'sandbox' : undefined
  return (
    <div
      className="screen-note"
      role="alert"
    >
      <b>{t(need ? `screen.${need}` : 'screen.failed')}</b>
      <span className="muted">{need ? t(`screen.${need}Note`) : msg(error)}</span>
      {need && install && <code>{install}</code>}
      <div className="hstack gap-2">
        {need && install && (
          <button
            type="button"
            className="btn"
            onClick={() => void copy(install)}
          >
            {t('screen.copy')}
          </button>
        )}
        <button
          type="button"
          className="btn"
          onClick={retry}
        >
          {t('tab.retry')}
        </button>
      </div>
    </div>
  )
}

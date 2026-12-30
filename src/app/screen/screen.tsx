/** @jsxImportSource react */
// A workspace's screen in its main-area tab (acts/tabs.ts openScreen): a page in the host's Chrome or a device connected
// to the host, live. active: its tab shows; a hidden one holds no stream, and the host keeps the page for a while.
import { useEffect, useRef, useState } from 'react'

import { callable, threadActs, threadsOn, useThreads } from '../../client/artifacts.ts'
import { installKey, installOf } from '../../client/installs/installs.ts'
import { msg } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import type { Installable } from '../../install-cmd.ts'
import {
  isKind,
  pageOf,
  quoteFor,
  SCREEN_PINS_MAX,
  type ScreenDevice,
  type ProjectId,
  type ScreenLog,
  SCREEN_SIZES,
  type ScreenSizeName,
  type ScreenState,
  type SessionId,
  type ScreenPins as Places,
  type Workspace,
} from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { SentImage } from '../chat/attach.tsx'
import type { QuoteActs } from '../chat/sel-pop.tsx'
import { Threads } from '../files/threads.tsx'
import { InstallButton } from '../hosts/install-button.tsx'
import { isPhone, touch } from '../phone/phone.tsx'
import { copy, isRemote } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { Chip, MenuButton } from '../ui/menu.tsx'
import { asked, ConfirmDialog, Empty, IconButton, Loading } from '../ui/ui.tsx'
import { ScreenConsole } from './console.tsx'
import { useEcho } from './echo.tsx'
import { barAddress, screenInput, shortAddress, webAddress } from './input.ts'
import { marksOf, ScreenPins } from './pins.tsx'
import { type Player, screenPlayer } from './player.ts'

// url: the page to go to; a new object for each ask, taken once.
export type ScreenAsk = { url?: string }
const taken = new WeakSet<ScreenAsk>()

// This device's own kind: a page of that kind takes the tab's size.
const ownSize = (): ScreenSizeName => (isPhone() ? 'phone' : touch() ? 'tablet' : 'computer')
const side = (n: number) => Math.min(Math.max(Math.round(n), 200), 2560) // hostd's limits (schema/params/screen.ts)
const RESIZE_MS = 200
const LOGS_MAX = 300 // lines of the console

export function ScreenPane({
  client,
  host,
  project,
  workspace,
  ask,
  active,
  ports,
  named,
  comment,
  install,
}: {
  client: WsClient
  host: string
  project: ProjectId
  workspace: Workspace
  ask: ScreenAsk
  active: boolean
  install: (t: Installable) => void
  ports: string[] // what listens in the workspace, as addresses on its host
  named: (at: string) => void // the page's short address, for the tab
  comment?: Pick<QuoteActs, 'reply'> & { session: SessionId } // the chat that a comment goes to; none: no comments
}) {
  const box = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    drawn = useRef<HTMLDivElement>(null),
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
    [device, setDevice] = useState(''), // its id; '': the page
    [devices, setDevices] = useState<ScreenDevice[]>([]),
    [typed, setTyped] = useState<string>(), // the address as edited; undefined: the page's
    [bad, setBad] = useState(false),
    [agent, setAgent] = useState(false), // it has the screen now
    [clearing, setClearing] = useState(false), // the profile: asked
    [platform, setPlatform] = useState(''),
    [room, setRoom] = useState({ width: 0, height: 0 })
  const echo = useEcho(state?.field ?? '', own !== 'computer')
  const path = pageOf(state?.url ?? ''),
    threads = threadsOn(useThreads(client, host, workspace, active)?.v ?? undefined, path),
    acts = threadActs(client.call, host, workspace.id, path)
  const [commenting, setCommenting] = useState(false),
    [held, setHeld] = useState<{ x: number; y: number }>(),
    [logs, setLogs] = useState<ScreenLog[]>(), // the console; undefined: closed
    [errors, setErrors] = useState(0), // of the page
    [places, setPlaces] = useState<Places>({}),
    [rolling, setRolling] = useState(false), // a finger scrolls the page here: the pins are behind it
    [listed, setListed] = useState(own === 'computer'),
    [focus, setFocus] = useState<{ id: string; n: number }>()
  const followed = threads.flatMap(({ id, pin }) => (pin ? [{ id, pin }] : [])).slice(0, SCREEN_PINS_MAX)
  const marks = marksOf(threads, places),
    opened = threads.filter((x) => x.state === 'open').length
  const now = { size, device, platform, ask, holds: !!comment && !device, followed, console: !!logs },
    cur = useRef(now)
  cur.current = now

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
    if (!ask.url || taken.has(ask)) return
    if (cur.current.device) return choose('') // a link opens the page; its stream then takes the ask
    if (!up.current) return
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
    setAgent(false)
    let fresh = true, // before the first state of a connection
      back = false, // the last page is asked for again
      asked: ReturnType<typeof look> | undefined
    const p = screenPlayer({
      client,
      host,
      canvas: canvas.current!,
      page: device ? null : drawn.current,
      look: () => ({ workspace: workspace.id, ...(asked = look()), ...(device && { device }) }),
      finger: own !== 'computer' && !device,
      state: (s) => {
        const first = fresh
        fresh = false
        // Till it is back, no empty page is shown: that would drop a comment being typed.
        back = !device && !s.url && !!page.current && (first || back)
        if (first && back) open(page.current)
        if (back) return
        if (!device) page.current = s.url || page.current
        setState(s)
      },
      agent: (a) => {
        setAgent(!!a)
        const c = canvas.current!.getBoundingClientRect(),
          b = box.current!.getBoundingClientRect(),
          k = c.width / (p.state?.width ?? c.width)
        if (a?.at) echo.acted(c.left - b.left + a.at.x * k, c.top - b.top + a.at.y * k)
      },
      drew: () => (echo.drew(), setRolling(false)),
      pins: setPlaces,
      logs: (x) => {
        setErrors(x.errors)
        if (x.lines) setLogs((had) => had && [...(x.all ? [] : had), ...x.lines!].slice(-LOGS_MAX))
      },
      open: () => {
        up.current = true
        setPhase('open')
        const now = look() // it may have changed while the stream opened
        if (!device && (now.width !== asked!.width || now.height !== asked!.height)) p.input({ do: 'size', ...now })
        p.input({ do: 'pins', list: cur.current.followed }) // the host follows them; a new connection knows none
        if (cur.current.console) p.input({ do: 'logs', on: true })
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
      scroll: { ...p.scroll, by: (dy) => (setRolling(true), p.scroll.by(dy)) },
      holds: () => cur.current.holds, // a device has a long press of its own
      held: setHeld,
      here: p,
      touched: (e) => {
        const r = box.current!.getBoundingClientRect()
        echo.touched(e.clientX - r.left, e.clientY - r.top)
      },
      typed: echo.typed,
      copy: () => {
        if (!device) void copy(p.selected().then((s) => s || Promise.reject(new Error(t('screen.unselected')))))
      },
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
          () => up.current && !device && cur.current.size === own && p.input({ do: 'size', ...look() }),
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
  }, [active, host, workspace.id, device, tries])
  useEffect(openAsk, [ask])

  useEffect(() => {
    if (up.current) player.current?.input({ do: 'pins', list: followed })
  }, [followed.map((x) => x.id).join()])

  const url = state?.url ?? ''
  useEffect(() => {
    setTyped(undefined)
    setBad(false)
    named(shortAddress(url))
  }, [url])

  const showLogs = (on: boolean) => {
    setLogs(on ? [] : undefined)
    player.current?.input({ do: 'logs', on })
  }
  const showThread = (id: string) => (setListed(true), setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 })))
  const pick = (s: ScreenSizeName) => {
    choose('')
    setSize(s)
    cur.current.size = s
    if (!device) player.current?.input({ do: 'size', ...look() })
  }
  function choose(id: string) {
    if (id === cur.current.device) return
    cur.current.device = id
    setDevice(id)
    setState(undefined)
    setPlaces({})
    setErrors(0)
    setLogs((x) => x && [])
    setCommenting(false)
  }
  const loadDevices = () => void client.call(host, 'screen.devices', {}).then(setDevices, () => {})
  const go = (to: 'back' | 'forward' | 'reload' | 'home' | 'apps') => player.current?.input({ do: 'go', to })
  const sizeHint = (s: ScreenSizeName) =>
    s === own ? t('screen.asTab') : `${SCREEN_SIZES[s].width}×${SCREEN_SIZES[s].height}`
  const sizes = (['computer', 'tablet', 'phone'] as const).map((value) => ({
    value,
    label: t(`screen.${value}`),
    hint: sizeHint(value),
  }))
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
        {device ? (
          <>
            <IconButton
              icon="circle"
              label={t('screen.home')}
              disabled={!live}
              onClick={() => go('home')}
            />
            <IconButton
              icon="layers"
              label={t('screen.apps')}
              disabled={!live}
              onClick={() => go('apps')}
            />
          </>
        ) : (
          <>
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
          </>
        )}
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
        {own !== 'phone' && (
          <Chip
            title={t('screen.which')}
            value={device || size}
            options={[...sizes, ...devices.map((d, i) => ({ value: d.id, label: d.name, hint: d.serial, sep: !i }))]}
            onChange={(v) => {
              const s = sizes.find((x) => x.value === v)
              if (s) pick(s.value)
              else choose(v)
            }}
            onOpen={loadDevices}
          />
        )}
        {comment
          && own !== 'phone' && ( // a phone's finger rests on the element
            <IconButton
              icon="quote"
              label={t('screen.commentPh')}
              className={commenting ? 'on' : undefined}
              aria-pressed={commenting}
              disabled={!live || !url}
              onClick={() => setCommenting((x) => !x)}
            />
          )}
        {own !== 'phone' && (
          <button
            type="button"
            className="btn sm flex-none"
            aria-pressed={!!logs}
            onClick={() => showLogs(!logs)}
          >
            {t('screen.console')}
            {errors > 0 && <span className="err">{errors}</span>}
          </button>
        )}
        {threads.length > 0 && (
          <button
            type="button"
            className="btn sm flex-none"
            aria-pressed={listed}
            aria-label={tn('thread.n', opened)}
            onClick={() => setListed((x) => !x)}
          >
            {own === 'phone' ? (
              <>
                <Icon name="messageSquare" /> {opened}
              </>
            ) : (
              tn('thread.n', opened)
            )}
          </button>
        )}
        {own !== 'computer' && (
          <IconButton
            icon="keyboard"
            label={t('screen.keyboard')}
            className={state?.field ? 'on' : undefined}
            disabled={!live || !url}
            onClick={() => keys.current?.focus({ preventScroll: true })}
          />
        )}
        {(own === 'phone' || !isRemote) && ( // a phone's row has no room for the sizes
          <MenuButton
            className="icon"
            label={t('menu.more')}
            onOpen={own === 'phone' ? loadDevices : undefined}
            items={() => [
              ...(own === 'phone'
                ? sizes.map((s) => ({
                    label: s.label,
                    hint: s.hint,
                    checked: !device && s.value === size,
                    act: () => pick(s.value),
                  }))
                : []),
              ...(own === 'phone'
                ? [
                    ...(devices.length ? [null] : []),
                    ...devices.map((d) => ({
                      label: d.name,
                      hint: d.serial,
                      checked: d.id === device,
                      act: () => choose(d.id),
                    })),
                    null,
                    ...(comment && device && live
                      ? [
                          {
                            label: t('screen.commentPh'),
                            checked: commenting,
                            act: () => setCommenting((x) => !x),
                          },
                        ]
                      : []),
                    {
                      label: t('screen.console'),
                      ...(errors > 0 && { hint: String(errors) }),
                      act: () => showLogs(!logs),
                    },
                  ]
                : []),
              ...(isRemote ? [] : [{ label: t('screen.clear'), danger: true, act: () => setClearing(true) }]),
            ]}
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
      <div className="fv-split">
        <div
          ref={box}
          className={`screen-room${rolling ? ' rolling' : ''}`}
          onKeyDown={(e) => commenting && e.key === 'Escape' && setCommenting(false)}
        >
          <div
            ref={drawn}
            className="screen-dom"
            aria-hidden="true"
            hidden={!url || !!error || !!device}
            style={state && fit ? { width: state.width * fit, height: state.height * fit } : undefined}
          />
          <canvas
            ref={canvas}
            hidden={!url || !!error}
            role="img"
            aria-label={state?.title || t('tab.screen')}
            style={state && fit ? { width: state.width * fit, height: state.height * fit } : undefined}
          />
          {!error
            && url
            && state
            && !!fit && ( // a cut keeps it: the words are in its field
              <ScreenPins
                state={state}
                fit={fit}
                canvas={canvas}
                player={player}
                places={places}
                marks={marks}
                labels={new Map(threads.map((x) => [x.id, x.quote?.split('\n')[0] ?? '']))}
                on={commenting && !!comment}
                held={held}
                took={() => setHeld(undefined)}
                sheet={own === 'phone'}
                close={() => setCommenting(false)}
                chats={comment ? callable(comment.session) : []}
                open={showThread}
                send={async (at, shot, text) =>
                  !!comment
                  && acts.start({
                    session: comment.session,
                    text,
                    quote: at.quote,
                    pin: at.pin,
                    ...(shot && { shot }),
                  })
                }
                add={(at, text) => comment?.reply(`${path}: ${quoteFor({ path, quote: at.quote })}`, text)}
              />
            )}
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
              host={host}
              install={install}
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
        {listed && url && (
          <Threads
            list={threads}
            acts={acts}
            page={{
              marks,
              focus,
              shot: (th) => (
                <SentImage
                  k={`${host}/${th.session}`}
                  id={th.shot!}
                  name={t('screen.before')}
                  f={(id) => client.call(host, 'session.image', { session: th.session, id })}
                />
              ),
            }}
          />
        )}
      </div>
      {logs && (
        <ScreenConsole
          logs={logs}
          threads={threads}
          send={comment && ((quote) => acts.open({ session: comment.session, text: t('screen.toChatNote'), quote }))}
          open={showThread}
          close={() => showLogs(false)}
        />
      )}
    </div>
  )
}

// The screen does not open: what the host lacks with its install, else the error itself. Once installed it opens.
function Fails({
  error,
  host,
  install,
  retry,
}: {
  error: unknown
  host: string
  install: (t: Installable) => void
  retry: () => void
}) {
  const need = isKind(error, 'browser') ? 'browser' : isKind(error, 'sandbox') ? 'sandbox' : undefined
  const key = installKey(host, 'chrome'),
    x = installOf(key),
    ran = useRef(false)
  useEffect(() => {
    if (need && ran.current && !x) retry()
    ran.current = !!x
  }, [!!x])
  return (
    <div
      className="screen-note"
      role="alert"
    >
      <b>{t(need ? `screen.${need}` : 'screen.failed')}</b>
      <span className="muted">{need ? t(`screen.${need}Note`) : msg(error)}</span>
      <div className="hstack gap-2">
        {need && (
          <InstallButton
            host={host}
            tool="chrome"
            label={t('screen.install')}
            install={install}
          />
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

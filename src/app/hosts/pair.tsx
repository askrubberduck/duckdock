/** @jsxImportSource react */
// The phone's side of pairing (serve --remote, remote.ts; the static page's: direct.tsx): the page has no device token,
// or its token no longer pairs. GET /pair names the machine; POST /pair spends the code the Mac
// shows (Settings › Remote access, hosts/devices.tsx) for a token, kept in localStorage. One refusal for a wrong, expired or used
// code: the server says no more.
import { type ReactNode, useState } from 'react'

import { t } from '../../i18n/index.ts'
import { CODE_ALPHABET } from '../../lib/client-choices.ts'
import { Icon } from '../ui/icons.tsx'

export const TOKEN = 'duckdock.device'
export type Who = { node: string | null; paired: boolean }
// code: type it; done: paired; error: the code was refused; revoked: the token no longer pairs; offline: the Mac does not answer (asleep, serve --remote down).
type PairState = 'code' | 'done' | 'error' | 'revoked' | 'offline'
// What this device calls itself when it pairs: a browser does not tell the model. An iPad says it
// is a Mac.
export const isIPad = () =>
  /iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
// Android's names Linux as well, and before itself.
export const deviceName = () =>
  isIPad() ? 'iPad' : ['iPhone', 'Android', 'Mac', 'Windows', 'Linux'].find((x) => navigator.userAgent.includes(x))
const typed = (s: string) =>
  [...s.toUpperCase()]
    .filter((c) => CODE_ALPHABET.includes(c))
    .slice(0, 8)
    .join('')

// What fails throws: the human's proxy answers 502 while serve --remote is down.
async function who(token?: string | null): Promise<Who> {
  const r = await fetch('/pair', {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(10_000), // a machine asleep answers nothing
  })
  if (!r.ok) throw new Error(`GET /pair: ${r.status}`)
  return r.json()
}
// ws.ts's question after a failed connect: false only when the server says this token no longer pairs here.
export const stillPairs = (token: string) =>
  who(token).then(
    (w) => w.paired,
    () => true,
  )

// The remote app's start: a token that still pairs goes on to the app (start); else the pairing screen. A code in the
// fragment (the Mac's QR) is taken and dropped from the address. revoked: the app's socket was closed by a revoke (ws.ts).
export async function remoteBoot(render: (el: ReactNode) => void, start: (token: string) => void, revoked = false) {
  const code = /^#pair=([\w-]+)$/.exec(location.hash)?.[1]
  if (code) history.replaceState(null, '', location.pathname + location.search)
  if (revoked) localStorage.removeItem(TOKEN)
  const token = localStorage.getItem(TOKEN)
  let w: Who
  try {
    w = await who(token)
  } catch {
    return token
      ? start(token)
      : render(
          <Pair
            who={null}
            init="offline"
          />,
        )
  } // the Mac is away: the app says offline
  if (token && w.paired) return start(token)
  if (token) localStorage.removeItem(TOKEN)
  render(
    <Pair
      who={w}
      init={token || revoked ? 'revoked' : 'code'}
      code={code}
    />,
  )
}

// The screens' parts. The name, then the title with the state's glyph in its colour, the note under it.
export const Hero = ({ icon, title, note }: { icon?: ReactNode; title: string; note: string }) => (
  <div className="vstack gap-3">
    <span className="mono strong">duckdock</span>
    <div>
      <h1 className="title hrow gap-2">
        {icon}
        {title}
      </h1>
      <span className="xs muted">{note}</span>
    </div>
  </div>
)
export const Facts = ({ rows }: { rows: [string, string | undefined][] }) => (
  <div className="card flush">
    {rows
      .filter(([, v]) => v)
      .map(([k, v]) => (
        <div
          key={k}
          className="line-row inset"
        >
          <span className="muted">{k}</span>
          <span className="trunc">{v}</span>
        </div>
      ))}
  </div>
)

// A code in its eight cells, on both sides of the pairing. label: its name, where no input beside it says it.
export const cells = (c: string, { cur = false, label }: { cur?: boolean; label?: string } = {}) => (
  <div
    className="pair-cells"
    role={label && 'img'}
    aria-label={label}
    aria-hidden={!label}
  >
    {[...Array(8)].map((_, i) => [
      i === 4 && <i key="gap" />,
      <b
        key={i}
        className={cur && i === c.length ? 'cur' : undefined}
      >
        {c[i] ?? ''}
      </b>,
    ])}
  </div>
)

export function Pair({
  who: w,
  init,
  code: initCode = '',
  post = (code) =>
    fetch('/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, name: deviceName() }),
    }),
  open = () => location.reload(),
  again = open,
  keep = (token) => localStorage.setItem(TOKEN, token),
  direct,
}: {
  who: Who | null
  init: PairState
  code?: string
  post?: (code: string) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>
  open?: () => void // done: on to the app
  again?: () => void // offline: try again
  keep?: (token: string) => void
  direct?: boolean // the static page's (direct.tsx): it is on the Home Screen already
}) {
  const [st, setSt] = useState(init)
  const [code, setCode] = useState(typed(initCode))
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    try {
      const r = await post(code)
      if (!r.ok) return setSt(r.status === 403 ? 'error' : 'offline') // 403: the code was refused; else it never got there
      const p = (await r.json()) as { token: string; name: string }
      keep(p.token)
      setName(p.name)
      setSt('done')
    } catch {
      setSt('offline')
    } finally {
      setBusy(false)
    }
  }
  const mac = w?.node ?? undefined
  const hero = (icon: 'check' | 'x' | 'key' | null, title: string, note: string) =>
    Hero({
      icon: icon && (
        <span className={icon === 'check' ? 'ok' : 'err'}>
          <Icon name={icon} />
        </span>
      ),
      title,
      note,
    })
  return (
    <div
      className="pair-screen"
      data-state={st}
    >
      <main>
        {st === 'code' && (
          <>
            {hero(null, t('pair.title'), t(initCode && direct ? 'direct.codeNote' : 'pair.note'))}
            <label className="pair-entry">
              {cells(code, { cur: true })}
              <input
                className="input"
                name="pair-code"
                aria-label={t('devices.code')}
                value={code}
                autoFocus
                autoCapitalize="characters"
                autoComplete="one-time-code"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => setCode(typed(e.target.value))}
                onKeyDown={(e) => e.key === 'Enter' && code.length === 8 && !busy && void submit()}
              />
            </label>
            {Facts({
              rows: [
                [t('pair.mac'), mac],
                [t('direct.how'), direct ? t('direct.directly') : undefined],
              ],
            })}
          </>
        )}
        {st === 'done' && (
          <>
            {hero('check', t('pair.okTitle'), t(direct ? 'direct.okNote' : 'pair.okNote'))}
            {Facts({
              rows: [
                [t('pair.device'), name],
                [t('pair.mac'), mac],
              ],
            })}
          </>
        )}
        {st === 'error' && (
          <>
            {hero('x', t('pair.errTitle'), t('pair.errNote'))}
            <div className="pair-dim">{cells(code)}</div>
          </>
        )}
        {st === 'revoked' && hero('key', t('pair.revTitle'), t('pair.revNote'))}
        {st === 'offline' && hero('x', t('pair.offTitle'), t('pair.offNote'))}
      </main>
      <div className="pair-dock">
        {st === 'code' && (
          <>
            <div className="muted">{t('pair.hint')}</div>
            <button
              className="btn solid"
              disabled={code.length !== 8 || busy}
              onClick={() => void submit()}
            >
              {busy && <span className="spin" />}
              {t('pair.pair')}
            </button>
          </>
        )}
        {st === 'done' && (
          <button
            className="btn solid"
            onClick={open}
          >
            {t('pair.open')}
          </button>
        )}
        {st === 'error' && (
          <button
            className="btn solid"
            onClick={() => (setCode(''), setSt('code'))}
          >
            {t('pair.again')}
          </button>
        )}
        {st === 'revoked' && (
          <button
            className="btn solid"
            onClick={() => (setCode(''), setSt('code'))}
          >
            {t('pair.pairAgain')}
          </button>
        )}
        {st === 'offline' && (
          <button
            className="btn solid"
            onClick={again}
          >
            {t('pair.retry')}
          </button>
        )}
      </div>
    </div>
  )
}

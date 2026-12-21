/** @jsxImportSource react */
// The phone's side of pairing (serve --remote, remote.ts; the static page's: direct.tsx): the page has no device token,
// or its token no longer pairs. GET /pair names the node and the tailnet login the request came with; POST /pair spends the code the Mac
// shows (Settings › Remote access, devices.tsx) for a token, kept in localStorage. One refusal for a wrong, expired or used
// code: the server says no more.
import { type ReactNode, useState } from 'react'

import { t } from '../i18n/index.ts'
import { Icon } from './ui/icons.tsx'

export const TOKEN = 'duckdock.device'
export type Who = { node: string | null; login: string; owner: boolean; paired: boolean }
// code: type it; done: paired; error: the code was refused; revoked: the token no longer pairs; foreign: this login
// (or none: a guest, a tagged node) may not pair; offline: the Mac does not answer (asleep, serve --remote down).
type PairState = 'code' | 'done' | 'error' | 'revoked' | 'foreign' | 'offline'
const ALPHABET = /[^A-HJKMNP-Z2-9]/g // devices.ts's: no 0/O, 1/I/L
const typed = (s: string) => s.toUpperCase().replace(ALPHABET, '').slice(0, 8)

// null: refused (403: no tailnet login came with the request); anything else that fails throws (tailscale serve
// answers 502 while serve --remote is down).
async function who(token?: string | null): Promise<Who | null> {
  const r = await fetch('/pair', { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  if (r.status === 403) return null
  if (!r.ok) throw new Error(`GET /pair: ${r.status}`)
  return r.json()
}
// ws.ts's question after a failed connect: false only when the server says this token no longer pairs here.
export const stillPairs = (token: string) =>
  who(token).then(
    (w) => !!w?.paired,
    () => true,
  )

// The remote app's start: a token that still pairs goes on to the app (start); else the pairing screen. A code in the
// fragment (the Mac's QR) is taken and dropped from the address. revoked: the app's socket was closed by a revoke (ws.ts).
export async function remoteBoot(render: (el: ReactNode) => void, start: (token: string) => void, revoked = false) {
  const code = /^#pair=([\w-]+)$/.exec(location.hash)?.[1]
  if (code) history.replaceState(null, '', location.pathname + location.search)
  if (revoked) localStorage.removeItem(TOKEN)
  const token = localStorage.getItem(TOKEN)
  let w: Who | null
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
  if (token && w?.paired) return start(token)
  if (token && w) localStorage.removeItem(TOKEN)
  render(
    <Pair
      who={w}
      init={!w?.owner ? 'foreign' : token || revoked ? 'revoked' : 'code'}
      code={code}
    />,
  )
}

// The screens' parts. The name, then the title with the state's glyph in its colour, the note under it.
export const Hero = ({ icon, title, note }: { icon?: ReactNode; title: string; note: string }) => (
  <div className="hrow gap-3">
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

export function Pair({
  who: w,
  init,
  code: initCode = '',
  post = (code) =>
    fetch('/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) }),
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
  direct?: boolean // the static page's (direct.tsx): no login, and it is on the Home Screen already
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
  const cells = (c: string, cur = false) => (
    <div
      className="pair-cells"
      aria-hidden="true"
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
              {cells(code, true)}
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
                [t('pair.login'), w?.login && `${w.login} ✓`],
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
                [t('pair.login'), w?.login],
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
        {st === 'foreign' && hero('key', t('pair.tailTitle'), t('pair.tailNote'))}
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

/** @jsxImportSource react */
// An agent's sign-in that hostd runs (client/agent-login.ts), as a dialog: its account kind first when the agent takes
// one (AGENT_TRAITS.loginWays), then its page and code while it waits, the page's code typed back when it takes one,
// then how it ended. A browser one opens its page here once; closing the dialog cancels a sign-in still open.
import { useEffect, useRef, useState } from 'react'

import { AGENT_TRAITS } from '../agents.ts'
import { accountLine, loginHow, signIn, type SignIn } from '../client/agent-login.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind, LoginWays } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { copy, isRemote } from './tauri.ts'
import { Seg } from './ui/menu.tsx'
import { Dialog, Switch } from './ui/ui.tsx'

export function SignInDialog({
  client,
  host,
  agent,
  device,
  open,
  close,
}: {
  client: WsClient
  open: (url: string) => void // as Settings › Links says: through the host is a remote one's way
  host: string
  agent: AgentKind
  device?: boolean
  close: () => void
}) {
  const how = loginHow(host, device, !isRemote)
  const offers = AGENT_TRAITS[agent].loginWays
  const [ways, setWays] = useState<LoginWays>({})
  const [started, setStarted] = useState(!offers.console && !offers.sso) // else the ways are asked first
  const [s, setS] = useState<SignIn>({ state: 'asking' })
  const [code, setCode] = useState('')
  const [run, setRun] = useState(0) // a try again starts a fresh one
  const cancel = useRef(() => {})
  useEffect(() => {
    if (!started) return
    let opened = false
    setCode('')
    cancel.current = signIn(
      client,
      host,
      agent,
      how,
      (x) => {
        setS(x)
        if (x.state === 'waiting' && (how === 'browser' || x.send) && !opened) ((opened = true), open(x.url))
      },
      ways,
    )
    return () => cancel.current()
  }, [run, started])
  const done = () => (cancel.current(), close())
  return (
    <Dialog
      className="sign-in"
      onClose={done}
      onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), done())} // never Settings' Esc under it
      aria-label={t('signin.title', { agent, host })}
    >
      <h3>{t('signin.title', { agent, host })}</h3>
      {!started && (
        <>
          {offers.console && (
            <label>
              {t('signin.account')}
              <span>
                <Seg
                  value={ways.console ? 'console' : 'sub'}
                  label={t('signin.account')}
                  options={[
                    { value: 'sub', label: t('signin.subscription') },
                    { value: 'console', label: 'Console' },
                  ]}
                  onChange={(v) => setWays((w) => ({ ...w, console: v === 'console' }))}
                />
              </span>
            </label>
          )}
          {offers.sso && (
            <label>
              {t('signin.sso')}
              <span>
                <Switch
                  checked={!!ways.sso}
                  onChange={(e) => setWays((w) => ({ ...w, sso: e.currentTarget.checked }))}
                />
              </span>
            </label>
          )}
          {offers.console && <p className="dim small">{t('signin.consoleHint')}</p>}
        </>
      )}
      {started && s.state === 'asking' && <p className="dim">{t('signin.start')}</p>}
      {s.state === 'checking' && <p className="dim">{t('signin.checking')}</p>}
      {s.state === 'waiting' && (
        <>
          <p>{t(s.send ? 'signin.paste' : s.code ? 'signin.device' : 'signin.browser')}</p>
          <div className="sign-in-url">
            <button
              type="button"
              className="link mono trunc"
              onClick={() => open(s.url)}
            >
              {s.url}
            </button>
            <button
              type="button"
              className="sm"
              onClick={() => (s.code ? copy(s.url) : open(s.url))}
            >
              {t(s.code ? 'chat.copy' : 'signin.reopen')}
            </button>
          </div>
          {s.code && (
            <>
              <div className="sign-in-code mono">{s.code}</div>
              <button
                type="button"
                className="sm"
                onClick={() => copy(s.code!)}
              >
                {t('signin.copyCode')}
              </button>
            </>
          )}
          {s.send && (
            <form
              className="sign-in-paste"
              onSubmit={(e) => (e.preventDefault(), code.trim() && s.send!(code.trim()))}
            >
              <input
                className="mono"
                autoFocus
                value={code}
                placeholder={t('signin.codeField')}
                aria-label={t('signin.codeField')}
                onChange={(e) => setCode(e.currentTarget.value)}
              />
              <button
                type="submit"
                className="primary"
                disabled={!code.trim()}
              >
                {t('signin.send')}
              </button>
            </form>
          )}
          <p className="dim small">{t('signin.wait')}</p>
        </>
      )}
      {s.state === 'done' && <p className="ok">{t('signin.ok')}</p>}
      {s.state === 'done' && s.account && <p className="small">{accountLine(s.account)}</p>}
      {s.state === 'failed' && (
        <p className="warn">
          {t('signin.failed')}
          {s.error && `: ${s.error}`}
        </p>
      )}
      <div className="actions">
        {!started && (
          <button
            type="button"
            className="primary"
            onClick={() => setStarted(true)}
          >
            {t('signin.go')}
          </button>
        )}
        {s.state === 'failed' && (
          <button
            type="button"
            className="primary"
            onClick={() =>
              offers.console || offers.sso ? (setStarted(false), setS({ state: 'asking' })) : setRun((n) => n + 1)
            } // the account asked again
          >
            {t('signin.again')}
          </button>
        )}
        <button
          type="button"
          className={s.state === 'done' ? 'primary' : undefined}
          onClick={done}
        >
          {t(s.state === 'done' || s.state === 'failed' ? 'signin.close' : 'signin.cancel')}
        </button>
      </div>
    </Dialog>
  )
}

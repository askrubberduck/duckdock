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
import { Dialog, IconButton, Switch } from './ui/ui.tsx'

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
      onClose={done}
      onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), done())} // never Settings' Esc under it
      aria-label={t('signin.title', { agent, host })}
    >
      <div className="dialog-head">
        <h2 className="title">{t('signin.title', { agent, host })}</h2>
        <IconButton
          icon="x"
          label={t('settings.close')}
          onClick={done}
        />
      </div>
      <div className="sign-in">
        {!started && (
          <>
            {offers.console && (
              <div className="setting-row compact">
                <span className="xs muted">{t('signin.account')}</span>
                <div className="setting-ctl">
                  <Seg
                    value={ways.console ? 'console' : 'sub'}
                    label={t('signin.account')}
                    options={[
                      { value: 'sub', label: t('signin.subscription') },
                      { value: 'console', label: 'Console' },
                    ]}
                    onChange={(v) => setWays((w) => ({ ...w, console: v === 'console' }))}
                  />
                </div>
              </div>
            )}
            {offers.sso && (
              <div className="setting-row compact">
                <span className="xs muted">{t('signin.sso')}</span>
                <div className="setting-ctl">
                  <Switch
                    checked={!!ways.sso}
                    aria-label={t('signin.sso')}
                    onChange={(e) => setWays((w) => ({ ...w, sso: e.currentTarget.checked }))}
                  />
                </div>
              </div>
            )}
            {offers.console && <p className="muted">{t('signin.consoleHint')}</p>}
          </>
        )}
        {started && s.state === 'asking' && <p className="muted">{t('signin.start')}</p>}
        {s.state === 'checking' && <p className="muted">{t('signin.checking')}</p>}
        {s.state === 'waiting' && (
          <>
            <p>{t(s.send ? 'signin.paste' : s.code ? 'signin.device' : 'signin.browser')}</p>
            <div className="sign-in-url">
              <button
                type="button"
                className="link mono trunc"
                title={s.url}
                onClick={() => open(s.url)}
              >
                {s.url}
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => (s.code ? copy(s.url) : open(s.url))}
              >
                {t(s.code ? 'chat.copy' : 'signin.reopen')}
              </button>
            </div>
            {s.code && (
              <>
                <div className="card items-center">
                  <b className="title mono">{s.code}</b>
                </div>
                <button
                  type="button"
                  className="btn sm"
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
                  className="input mono grow"
                  autoFocus
                  value={code}
                  placeholder={t('signin.codeField')}
                  aria-label={t('signin.codeField')}
                  onChange={(e) => setCode(e.currentTarget.value)}
                />
                <button
                  type="submit"
                  className="btn solid"
                  disabled={!code.trim()}
                >
                  {t('signin.send')}
                </button>
              </form>
            )}
            <p className="muted">{t('signin.wait')}</p>
          </>
        )}
        {s.state === 'done' && <p className="ok">{t('signin.ok')}</p>}
        {s.state === 'done' && s.account && <p>{accountLine(s.account)}</p>}
        {s.state === 'failed' && (
          <p className="warn">
            {t('signin.failed')}
            {s.error && `: ${s.error}`}
          </p>
        )}
      </div>
      <div className="dialog-foot">
        <button
          type="button"
          className={s.state === 'done' ? 'btn solid' : 'btn'}
          onClick={done}
        >
          {t(s.state === 'done' || s.state === 'failed' ? 'signin.close' : 'signin.cancel')}
        </button>
        {!started && (
          <button
            type="button"
            className="btn solid"
            onClick={() => setStarted(true)}
          >
            {t('signin.go')}
          </button>
        )}
        {s.state === 'failed' && (
          <button
            type="button"
            className="btn solid"
            onClick={() =>
              offers.console || offers.sso ? (setStarted(false), setS({ state: 'asking' })) : setRun((n) => n + 1)
            } // the account asked again
          >
            {t('signin.again')}
          </button>
        )}
      </div>
    </Dialog>
  )
}

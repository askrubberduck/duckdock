// An agent's sign-in that hostd runs (client/agent-login.ts), as a dialog: its page and code while it waits, then how
// it ended. A browser one opens its page here once; closing the dialog cancels a sign-in still open.
import { useEffect, useRef, useState } from 'react'

import { accountLine, loginHow, signIn, type SignIn } from '../client/agent-login.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { copy, isRemote } from './tauri.ts'
import { Dialog } from './ui/ui.tsx'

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
  const [s, setS] = useState<SignIn>({ state: 'asking' })
  const [run, setRun] = useState(0) // a try again starts a fresh one
  const cancel = useRef(() => {})
  useEffect(() => {
    let opened = false
    cancel.current = signIn(client, host, agent, how, (x) => {
      setS(x)
      if (x.state === 'waiting' && how === 'browser' && !opened) ((opened = true), open(x.url))
    })
    return () => cancel.current()
  }, [run])
  const done = () => (cancel.current(), close())
  return (
    <Dialog
      className="sign-in"
      onClose={done}
      onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), done())} // never Settings' Esc under it
      aria-label={t('signin.title', { agent, host })}
    >
      <h3>{t('signin.title', { agent, host })}</h3>
      {s.state === 'asking' && <p className="dim">{t('signin.start')}</p>}
      {s.state === 'waiting' && (
        <>
          <p>{t(s.code ? 'signin.device' : 'signin.browser')}</p>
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
        {s.state === 'failed' && (
          <button
            type="button"
            className="primary"
            onClick={() => setRun((n) => n + 1)}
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

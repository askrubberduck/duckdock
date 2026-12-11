/** @jsxImportSource react */
// Dialogs that show a log or a list: recent notices, a failed install's log, a view's failed build.
import { installOf } from '../client/installs.ts'
import { run } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { notices } from './notices.ts'
import { LogView } from './term.tsx'
import { Dialog } from './ui/ui.tsx'

// Recent notices, newest first.
export function Notices({ close }: { close: () => void }) {
  return (
    <Dialog
      className="notices"
      onClose={close}
    >
      <h3>{t('cmd.notices')}</h3>
      {!notices().length ? (
        <p className="muted">{t('notices.empty')}</p>
      ) : (
        <ul className="notice-log">
          {notices()
            .toReversed()
            .map((x) => (
              <li
                key={x.id}
                className={x.level}
              >
                <span className="muted mono">{new Date(x.ts).toLocaleTimeString()}</span> {x.text}
                {x.count > 1 && <span className="badge">×{x.count}</span>}
              </li>
            ))}
        </ul>
      )}
    </Dialog>
  )
}

// A failed hidden install's or update's log (client/installs.ts): its command and exit, the output; Open in terminal
// runs it the old way, Retry hidden again. Gone (a retry that succeeded): nothing.
export function InstallLog({ id, close }: { id: string; close: () => void }) {
  const x = installOf(id)
  if (!x || x.code === undefined) return null
  const { tool, host } = x
  return (
    <Dialog
      className="notices install-log"
      onClose={close}
    >
      <h3>{t(x.up ? 'update.logTitle' : 'install.logTitle', { tool, host })}</h3>
      <p className="muted">{t('install.exit', { code: x.code })}</p>
      {x.log ? <LogView text={x.log} /> : <p className="muted">{t('panel.noOutput')}</p>}
      {x.sudo && (
        <div
          className="banner warn"
          role="status"
        >
          {t('install.sudo', { tool, host })}
        </div>
      )}
      <div className="actions">
        <button
          type="button"
          className="btn ghost"
          onClick={close}
        >
          {t('settings.close')}
        </button>
        <button
          className="btn"
          type="button"
          title={t('install.termTip')}
          onClick={() => (close(), x.term())}
        >
          {t('install.openTerm')}
        </button>
        <button
          type="button"
          className="btn solid"
          autoFocus
          onClick={() => (close(), void run(x.retry()))}
        >
          {t('install.retry')}
        </button>
      </div>
    </Dialog>
  )
}

// A view's failed build (ViewState.log, hostd's redacted tail).
export function ViewLog({ title, log, close }: { title: string; log: string; close: () => void }) {
  return (
    <Dialog
      className="notices"
      onClose={close}
    >
      <h3>{title}</h3>
      <LogView text={log} />
      <div className="actions">
        <button
          type="button"
          className="btn solid"
          autoFocus
          onClick={close}
        >
          {t('labs.done')} <kbd>esc</kbd>
        </button>
      </div>
    </Dialog>
  )
}

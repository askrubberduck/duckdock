/** @jsxImportSource react */
// Dialogs that show a log or a list: recent notices, a failed install's log.
import { installOf, toolName } from '../../client/installs/installs.ts'
import { run } from '../../client/notices.ts'
import { useDomainValue } from '../../client/scope.ts'
import { clockSec } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import { LogView } from '../term/term.tsx'
import { Dialog } from '../ui/ui.tsx'

// Recent notices, newest first.
export function Notices({ close }: { close: () => void }) {
  const list = useDomainValue('notices', (s) => s.list)
  return (
    <Dialog onClose={close}>
      <h2 className="title">{t('cmd.notices')}</h2>
      {!list.length ? (
        <p className="muted">{t('notices.empty')}</p>
      ) : (
        <div
          className="scroll-box px-3"
          style={{ maxHeight: '60vh' }}
        >
          {list.toReversed().map((x) => (
            <div
              key={x.id}
              className="line-row dense items-start"
            >
              <span>
                <span className="meta">{clockSec(x.ts)}</span>{' '}
                <span className={x.level === 'error' ? 'err' : undefined}>{x.text}</span>
              </span>
              {x.count > 1 && <span className="meta">×{x.count}</span>}
            </div>
          ))}
        </div>
      )}
    </Dialog>
  )
}

// A failed hidden install's or update's log (client/installs/installs.ts): its command and exit, the output; Open in terminal
// runs it the old way, Retry hidden again. Gone (a retry that succeeded): nothing.
export function InstallLog({ id, close }: { id: string; close: () => void }) {
  const x = installOf(id)
  if (!x || x.code === undefined) return null
  const { tool, host } = x
  return (
    <Dialog onClose={close}>
      <h2 className="title">{t(x.up ? 'update.logTitle' : 'install.logTitle', { tool: toolName(tool), host })}</h2>
      <p className="muted">{t('install.exit', { code: x.code })}</p>
      {x.log ? <LogView text={x.log} /> : <p className="muted">{t('panel.noOutput')}</p>}
      {x.sudo && (
        <div
          className="banner warn"
          role="status"
        >
          {t('install.sudo', { tool: toolName(tool), host })}
        </div>
      )}
      <div className="dialog-foot">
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

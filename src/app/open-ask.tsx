/** @jsxImportSource react */
// The ask before a link opens, and the host a link may open through.
import { t } from '../i18n/index.ts'
import { letter } from './keys.ts'
import { isRemote } from './tauri.ts'
import { Dialog } from './ui/ui.tsx'

// The host a link may open through (OpenAsk's first choice, the Links setting's "host"): a remote one; none from a paired
// device, which opens links in its own browser.
export const linkVia = (host?: string) => (host && host !== 'local' && !isRemote ? host : undefined)
// The ask before a link opens: through its host (remote only), the system browser, or onto the clipboard. Each choice
// has its letter; Esc cancels.
export function OpenAsk({
  url,
  host,
  pty,
  go,
  close,
}: {
  url: string
  host?: string
  pty?: number
  go: (how: 'host' | 'system' | 'copy') => void
  close: () => void
}) {
  const opts = [
    ...(host ? [['host', 'h', t('open.viaHost', { host })] as const] : []),
    ['system', 'b', t('open.system')] as const,
    ['copy', 'c', t('open.copy')] as const,
  ]
  const pick = (how: 'host' | 'system' | 'copy') => (close(), go(how))
  return (
    <Dialog
      className="open-ask"
      onClose={close}
      onKeyDown={(e) => {
        const o = !e.metaKey && !e.ctrlKey && !e.altKey && opts.find((x) => x[1] === letter(e))
        if (o) (e.preventDefault(), pick(o[0]))
        else if (e.key === 'Escape') (e.preventDefault(), close()) // only the ask: what is under it stays
      }}
    >
      <div className="dialog-head">
        <b>{t(pty === undefined ? 'open.title' : 'open.loginTitle')}</b>
      </div>
      <p className="mono xs muted url">{url}</p>
      {host && <span className="xs muted">{t(pty === undefined ? 'open.hostNote' : 'open.loginNote', { host })}</span>}
      <div className="dialog-foot flex-wrap">
        <button
          className="btn sm"
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        {opts.map(([how, k, label], i) => (
          <button
            key={how}
            autoFocus={i === 0}
            className={i === 0 ? 'btn solid sm' : 'btn sm'}
            onClick={() => pick(how)}
          >
            {label} <kbd>{k}</kbd>
          </button>
        ))}
      </div>
    </Dialog>
  )
}

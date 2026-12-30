/** @jsxImportSource react */
// A tool's install on a host as one button, through its whole run.
import { installKey, installOf } from '../../client/installs/installs.ts'
import { t } from '../../i18n/index.ts'
import type { Installable } from '../../install-cmd.ts'

// The install goes on hidden (client/installs/installs.ts); one that stops at a password goes on in a terminal.
export function InstallButton({
  host,
  tool,
  label,
  install,
}: {
  host: string
  tool: Installable
  label: string
  install: (t: Installable) => void
}) {
  const x = installOf(installKey(host, tool))
  const [text, act] = !x
    ? [label, () => install(tool)]
    : x.code === undefined
      ? [x.queued ? t('install.queued') : x.terminal ? t('install.terminal') : t('install.installing'), x.show]
      : x.sudo
        ? [t('install.openTerm'), x.term]
        : [t('install.retry'), () => void x.retry()]
  return (
    <button
      type="button"
      className="btn solid"
      title={x?.error}
      onClick={act}
    >
      {text}
    </button>
  )
}

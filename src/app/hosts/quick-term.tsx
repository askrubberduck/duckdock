/** @jsxImportSource react */
// The quick terminal: one of the current host's, over any page. Hidden, its program runs on; kept, it is a row of
// Terminals. Its body is the terminals' page's (space-page.tsx).
import { useEffect } from 'react'

import { shellHost } from '../../client/spaces.ts'
import { t } from '../../i18n/index.ts'
import type { Spaces } from '../hooks/use-spaces.ts'
import { Slot } from '../layout/split.tsx'
import { Icon } from '../ui/icons.tsx'

export function QuickTerm({ m }: { m: Spaces }) {
  const pane = m.quick!.pane
  // the focus goes back where it was, or to the page's terminal if that is gone
  useEffect(() => {
    const was = m.quick!.back
    return () => {
      const at = was?.isConnected ? was : document.querySelector<HTMLElement>('[data-on] .xterm-helper-textarea')
      at?.focus()
    }
  }, [])
  return (
    <section
      className="quick-term"
      aria-label={t('cmd.quickTerm')}
    >
      <header className="topbar">
        <div className="hrow gap-2">
          <Icon name="zap" />
          <strong>{t('cmd.quickTerm')}</strong>
          <span className="xs muted">{shellHost(pane)}</span>
        </div>
        <div className="hrow gap-2">
          <button
            type="button"
            className="btn sm"
            onClick={m.acts.keep}
          >
            {t('space.keep')}
          </button>
          <button
            type="button"
            className="btn sm ghost"
            onClick={m.acts.quick}
          >
            {t('space.hide')}
          </button>
        </div>
      </header>
      <Slot
        keys={[pane]}
        className="terms"
      />
    </section>
  )
}

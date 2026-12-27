/** @jsxImportSource react */
// Shared find/filter bar: simple filter (.panel-filter) or match stepper (.term-find).
import { t } from '../../i18n/index.ts'
import { IconButton } from './ui.tsx'

export function FindBar({
  value,
  onChange,
  placeholder,
  autoFocus,
  step,
  count,
  onClose,
}: {
  value: string
  onChange: (v: string) => void
  placeholder: string
  autoFocus?: boolean
  step?: (d: -1 | 1) => void
  count?: { i: number; n: number }
  onClose?: () => void
}) {
  if (!step)
    return (
      <div className="panel-filter">
        <input
          className="input mono"
          type="search"
          value={value}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && value && (e.preventDefault(), onChange(''))}
        />
      </div>
    )
  return (
    <div className="term-find">
      <input
        autoFocus={autoFocus}
        className="input mono"
        value={value}
        aria-label={placeholder}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') step(e.shiftKey ? -1 : 1)
          else if (e.key === 'Escape' && onClose) onClose()
          else return
          e.preventDefault()
          e.stopPropagation()
        }}
      />
      {value && count && (
        <span className="muted mono">
          {count.n > 0 && count.i >= 0
            ? t('term.found', { i: count.i + 1, n: count.n })
            : t('term.found', { i: 0, n: 0 })}
        </span>
      )}
      <IconButton
        icon="arrowUp"
        label={t('nav.prev')}
        disabled={!value || !count?.n}
        onClick={() => step(-1)}
      />
      <IconButton
        icon="arrowDown"
        label={t('nav.next')}
        disabled={!value || !count?.n}
        onClick={() => step(1)}
      />
      {onClose && (
        <IconButton
          icon="x"
          label={t('settings.close')}
          onClick={onClose}
        />
      )}
    </div>
  )
}

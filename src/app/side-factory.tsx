/** @jsxImportSource react */
// The sidebar's factory parts: the Factory page's row, with its Needs you count, and the mark of a factory chat.
import { t } from '../i18n/index.ts'
import type { ChatKind } from '../protocol.ts'
import { lab } from './models.tsx'
import { pressKeys, type SideActions } from './side.tsx'
import { Icon } from './ui/icons.tsx'

// The Factory page's row (its lab on), under Work and Usage: drawn in the Sidebar's tree, as its other rows.
export const factoryRow = (factory: SideActions['factory']) =>
  lab('factory') && (
    <div
      className={`nav-it${factory.on ? ' on' : ''}`}
      onClick={() => factory.open()}
      {...pressKeys(() => factory.open())}
    >
      <span className="lead">
        <span className="ic-slot">
          <Icon
            name="zap"
            size={14}
          />
        </span>
        <span className="trunc">{t('factory.title')}</span>
      </span>
      {factory.n.needs > 0 && <span className="badge-need">{factory.n.needs}</span>}
    </div>
  )

// ⚙ after a factory chat's branch (null: the human's chat, none); its tooltip names the kind.
export function FactoryMark({ k }: { k: ChatKind | null }) {
  if (!k) return null
  const tip = t('side.factoryChat', { kind: t(`history.kind.${k}`) })
  return (
    <span
      className="muted"
      title={tip}
      aria-label={tip}
    >
      ⚙
    </span>
  )
}

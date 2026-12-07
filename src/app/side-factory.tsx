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
      className={`row work-row${factory.on ? ' sel' : ''}`}
      onClick={() => factory.open()}
      {...pressKeys(() => factory.open())}
    >
      <span className="glyph">
        <Icon
          name="zap"
          size={13}
        />
      </span>
      <span className="name trunc">
        <b>{t('factory.title')}</b>
      </span>
      {factory.n.needs > 0 && (
        <span className="need-n">
          <span className="badge solid">{factory.n.needs}</span>
        </span>
      )}
    </div>
  )

// ⚙ after a factory chat's branch (null: the human's chat, none); its tooltip names the kind.
export function FactoryMark({ k }: { k: ChatKind | null }) {
  if (!k) return null
  const tip = t('side.factoryChat', { kind: t(`history.kind.${k}`) })
  return (
    <span
      className="factory-mark"
      title={tip}
      aria-label={tip}
    >
      ⚙
    </span>
  )
}

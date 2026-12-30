/** @jsxImportSource react */
import { t } from '../../i18n/index.ts'
import type { ChatKind } from '../../protocol.ts'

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

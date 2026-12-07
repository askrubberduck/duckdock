/** @jsxImportSource react */
// Queued messages waiting above the composer (Session.queue, Variant 1: quiet card above .composer .box).
import { useState } from 'react'

import type { PendingSend } from '../client/composer-domain.ts'
import { t } from '../i18n/index.ts'
import type { QueueAction, QueuedMessage } from '../protocol.ts'
import { Icon } from './ui/icons.tsx'

const isLong = (text: string, truncated?: true) => !!truncated || text.length > 90 || text.includes('\n')

export function QueueStrip({
  items,
  pending,
  paused,
  limited,
  canSteer,
  disabled,
  onAct,
}: {
  items: readonly QueuedMessage[]
  pending?: PendingSend | null
  paused?: boolean
  limited?: boolean
  canSteer: boolean
  disabled: boolean
  onAct: (id: string, action: QueueAction) => void
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  // The optimistic row goes on the frame its queued row comes in (Session.queue, by its session.send's rid).
  const showPending = !!pending && !items.some((x) => x.rid !== undefined && x.rid === pending.rid)
  if (!items.length && !showPending) return null

  const toggle = (id: string) =>
    setExpanded((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  const total = items.length + (showPending ? 1 : 0)
  const delivering = showPending || items.some((x) => x.sending)
  const hint = delivering
    ? t('queue.sendingHead')
    : paused
      ? t('queue.paused')
      : limited
        ? t('queue.limited')
        : t('queue.afterTurn')
  const importantHint = delivering || !!paused || !!limited
  const pct =
    showPending && pending.progress && pending.progress.total > 0
      ? Math.min(100, Math.round((pending.progress.done / pending.progress.total) * 100))
      : null

  return (
    <div
      className="queue"
      role="region"
      aria-label={t('queue.title')}
    >
      <div className="qm-head">
        <Icon
          name="clock"
          size={12}
        />
        <span className="qm-title">{t('queue.title')}</span>
        <span className="qm-count">{total}</span>
        <span className={`qm-hint trunc${importantHint ? ' important' : ''}`}>{hint}</span>
      </div>
      <div className="qm-list">
        {items.map((item, idx) => {
          const sending = !!item.sending
          const long = isLong(item.text, item.truncated)
          const open = expanded.has(item.id)
          const atts = item.attachments ?? []
          const off = disabled || sending
          return (
            <div
              key={item.id}
              className={`qm-row${sending ? ' sending' : ''}${open ? ' expanded' : ''}`}
            >
              <span className="qm-mark">{sending ? <span className="spin" /> : idx + 1}</span>
              <div className="qm-body">
                <div
                  className="qm-text"
                  onClick={long ? () => toggle(item.id) : undefined}
                >
                  {item.text
                    ? `${item.text}${item.truncated ? '…' : ''}`
                    : atts.length
                      ? atts.map((a) => a.name ?? t(`queue.${a.kind}`)).join(', ')
                      : ''}
                </div>
                {(sending || atts.length > 0 || long) && (
                  <div className="qm-meta">
                    {sending && <span className="qm-state">{t('queue.sending')}</span>}
                    {atts.map((a, i) => (
                      <span
                        key={i}
                        className="qm-att"
                      >
                        <Icon
                          name="paperclip"
                          size={10}
                        />
                        {a.name ?? t(`queue.${a.kind}`)}
                      </span>
                    ))}
                    {long && (
                      <button
                        type="button"
                        className="qm-more"
                        onClick={() => toggle(item.id)}
                      >
                        {t(open ? 'queue.collapse' : 'queue.expand')}
                      </button>
                    )}
                  </div>
                )}
              </div>
              <div className="qm-acts">
                {canSteer && (
                  <button
                    type="button"
                    className="qm-btn"
                    disabled={off}
                    title={t('queue.steer')}
                    aria-label={t('queue.steer')}
                    onClick={() => onAct(item.id, 'steer')}
                  >
                    <Icon
                      name="arrowUp"
                      size={13}
                    />
                  </button>
                )}
                <button
                  type="button"
                  className="qm-btn"
                  disabled={off}
                  title={t('queue.edit')}
                  aria-label={t('queue.edit')}
                  onClick={() => onAct(item.id, 'edit')}
                >
                  <Icon
                    name="pencil"
                    size={13}
                  />
                </button>
                <button
                  type="button"
                  className="qm-btn del"
                  disabled={off}
                  title={t('queue.delete')}
                  aria-label={t('queue.delete')}
                  onClick={() => onAct(item.id, 'delete')}
                >
                  <Icon
                    name="x"
                    size={13}
                  />
                </button>
              </div>
            </div>
          )
        })}
        {showPending && (
          <div
            className="qm-row sending"
            role="status"
            aria-live="polite"
          >
            <span className="qm-mark">
              <span className="spin" />
            </span>
            <div className="qm-body">
              <div className="qm-text">{pending.text}</div>
              <div className="qm-meta">
                <span className="qm-state">{pct !== null ? `${t('chat.uploading')} ${pct}%` : t('chat.sending')}</span>
                {pending.atts.map((a, i) => (
                  <span
                    key={`${a.name}-${i}`}
                    className="qm-att"
                  >
                    <Icon
                      name="paperclip"
                      size={10}
                    />
                    {a.name ?? t(a.mime ? 'queue.image' : 'queue.file')}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

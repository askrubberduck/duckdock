/** @jsxImportSource react */
// Queued messages waiting above the composer (Session.queue, Variant 1: quiet card above .composer .box).
import { useState } from 'react'

import { type PendingSend, sendPct } from '../client/composer-domain.ts'
import { t } from '../i18n/index.ts'
import type { QueueAction, QueuedMessage } from '../protocol.ts'
import { Icon } from './ui/icons.tsx'
import { IconButton } from './ui/ui.tsx'

const isLong = (text: string, truncated?: true) => !!truncated || text.length > 90 || text.includes('\n')

export function QueueStrip({
  items,
  pending,
  paused,
  limited,
  canSteer,
  disabled,
  offline,
  onAct,
}: {
  items: readonly QueuedMessage[]
  pending?: PendingSend | null
  paused?: boolean
  limited?: boolean
  canSteer: boolean
  disabled: boolean
  offline?: string // the reason in a disabled button's title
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
  const pct = showPending ? sendPct(pending) : null

  const att = (name: string, i: number) => (
    <span
      key={i}
      className="inline-att"
    >
      <span className="att-ic">
        <Icon
          name="paperclip"
          size={10}
        />
      </span>
      <span className="att-lbl">{name}</span>
    </span>
  )

  return (
    <div
      className="queue"
      role="region"
      aria-label={t('queue.title')}
    >
      <div className="queue-head">
        <span className="muted trunc">
          <b>{`${t('queue.title')} · ${total}`}</b>{' '}
          <span className={`qm-hint${importantHint ? ' important warn' : ''}`}>· {hint}</span>
        </span>
        {(paused || items.length > 1) && (
          <span className="hstack gap-1 flex-none">
            {paused && items.length > 0 && (
              <button
                type="button"
                className="btn sm"
                disabled={disabled || delivering}
                title={disabled ? offline : undefined}
                onClick={() => onAct('', 'resume')}
              >
                {t('queue.resume')}
              </button>
            )}
            {(items.length > 1 || (paused && items.length > 0)) && (
              <button
                type="button"
                className="btn ghost sm danger"
                disabled={disabled || delivering}
                title={disabled ? offline : undefined}
                onClick={() => onAct('', 'clear')}
              >
                {t('queue.clearAll')}
              </button>
            )}
          </span>
        )}
      </div>
      <div className="qm-list">
        {items.map((item, idx) => {
          const sending = !!item.sending
          const long = isLong(item.text, item.truncated)
          const open = expanded.has(item.id)
          const atts = item.attachments ?? []
          const off = disabled || sending,
            why = disabled ? offline : undefined
          return (
            <div
              key={item.id}
              className="queue-item"
            >
              <span className="vstack gap-1 grow">
                <span
                  className={`${open ? 'qm-text' : 'trunc'}${sending ? ' muted' : ''}`}
                  title={open ? undefined : item.text || undefined}
                  onClick={long ? () => toggle(item.id) : undefined}
                >
                  <span className="meta queue-num">{sending ? <span className="spin" /> : idx + 1}</span>
                  {item.text
                    ? `${item.text}${item.truncated ? '…' : ''}`
                    : atts.length
                      ? atts.map((a) => a.name ?? t(`queue.${a.kind}`)).join(', ')
                      : ''}
                </span>
                {(sending || atts.length > 0 || long) && (
                  <span className="hstack flex-wrap meta">
                    {sending && <span>{t('queue.sending')}</span>}
                    {atts.map((a, i) => att(a.name ?? t(`queue.${a.kind}`), i))}
                    {long && (
                      <button
                        type="button"
                        className="link muted"
                        onClick={() => toggle(item.id)}
                      >
                        {t(open ? 'queue.collapse' : 'queue.expand')}
                      </button>
                    )}
                  </span>
                )}
              </span>
              <span className="hstack flex-none">
                {items.length > 1 && (
                  <>
                    <IconButton
                      icon="arrowUp"
                      label={t('queue.moveUp')}
                      disabled={off || idx === 0 || !!items[idx - 1]?.sending}
                      onClick={() => onAct(item.id, 'up')}
                    />
                    <IconButton
                      icon="arrowDown"
                      label={t('queue.moveDown')}
                      disabled={off || idx === items.length - 1 || !!items[idx + 1]?.sending}
                      onClick={() => onAct(item.id, 'down')}
                    />
                  </>
                )}
                <button
                  type="button"
                  className="btn sm"
                  disabled={off}
                  title={why ?? (canSteer ? undefined : t('queue.interruptHint'))}
                  aria-label={t(canSteer ? 'queue.steer' : 'queue.interrupt')}
                  onClick={() => onAct(item.id, 'steer')}
                >
                  {t(canSteer ? 'queue.steer' : 'queue.interrupt')}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={off}
                  title={why ?? t('queue.edit')}
                  aria-label={t('queue.edit')}
                  onClick={() => onAct(item.id, 'edit')}
                >
                  <Icon
                    name="pencil"
                    size={12}
                  />
                </button>
                <IconButton
                  icon="x"
                  label={t('queue.delete')}
                  className="danger"
                  disabled={off}
                  title={why ?? t('queue.delete')}
                  onClick={() => onAct(item.id, 'delete')}
                />
              </span>
            </div>
          )
        })}
        {showPending && (
          <div
            className="queue-item"
            role="status"
            aria-live="polite"
          >
            <span className="vstack gap-1 grow">
              <span
                className="trunc muted"
                title={pending.text}
              >
                <span className="meta queue-num">
                  <span className="spin" />
                </span>
                {pending.text}
              </span>
              <span className="hstack flex-wrap meta">
                <span>{pct !== null ? `${t('chat.uploading')} ${pct}%` : t('chat.sending')}</span>
                {pending.atts.map((a, i) => att(a.name ?? t(a.mime ? 'queue.image' : 'queue.file'), i))}
              </span>
            </span>
          </div>
        )}
      </div>
    </div>
  )
}

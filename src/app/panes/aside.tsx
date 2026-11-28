/** @jsxImportSource react */
// The /btw cards under the open chat's transcript: its asides (Session.aside), each its question and hostd's reply.
// None is a message of the chat. The newest shows open, the older fold into a row each.
import { useState } from 'react'

import { key, type Key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Session } from '../../protocol.ts'
import { since } from '../chat-rows.tsx'
import { useRow } from '../hooks/use-slice.ts'
import { Markdown } from '../markdown.tsx'
import { run, type Client } from '../modals.tsx'
import { Elapsed } from '../ui/elapsed.tsx'
import { IconButton } from '../ui/ui.tsx'

export type AsideModel = { host: string; asides: Session[]; connected: boolean }
export type AsideActions = { call: Client['call']; open: (k: Key) => void }

const busy = (s: Session) => s.status === 'working' || s.status === 'needs-approval'

export function AsideCard({
  k,
  fold,
  unfold,
  m,
  a,
}: {
  k: Key
  fold: boolean
  unfold: () => void
  m: AsideModel
  a: AsideActions
}) {
  const s = useRow(k) // its reply as it grows: row:k alone moves
  const [text, setText] = useState('')
  if (!s?.aside) return null
  const { call } = a,
    host = m.host,
    session = s.id,
    q = s.title.trim() || s.id,
    on = busy(s),
    off = !m.connected
  const dismiss = () => void run(call(host, 'session.remove', { session }))
  const time = on && s.activeAt !== undefined && <Elapsed from={since(s.activeAt)} />
  if (fold)
    return (
      <div className="aside-fold small">
        <button
          className="link grow trunc"
          onClick={unfold}
        >
          ⑂ <b>{q}</b>
        </button>
        {time}
        <IconButton
          icon="x"
          label={t('btw.dismiss')}
          disabled={off}
          onClick={dismiss}
        />
      </div>
    )
  const keep = () => call(host, 'session.configure', { session, aside: false })
  const follow = () => {
    const v = text.trim()
    if (!v) return
    setText('')
    void run(call(host, 'session.send', { session, text: v }).catch((e) => (setText(v), Promise.reject(e))))
  }
  return (
    <div
      className="ask aside"
      role="group"
      aria-label={t('btw.title')}
    >
      <div className="aside-head small">
        ⑂ <b>{t('btw.title')}</b>
        <span className="dim">· {s.agent}</span>
        <span className="grow" />
        {time}
        <IconButton
          icon="x"
          label={t('btw.dismiss')}
          disabled={off}
          onClick={dismiss}
        />
      </div>
      <div className="dim">{q}</div>
      {s.reply && <Markdown text={s.reply.text} />}
      <div className="dim small">{t('btw.tip')}</div>
      {!on && (
        <div className="aside-f">
          <input
            className="grow"
            value={text}
            placeholder={t('btw.follow')}
            aria-label={t('btw.follow')}
            disabled={off}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && (e.preventDefault(), follow())}
          />
          <div className="actions">
            {s.reply && (
              <button
                className="sm"
                disabled={off}
                onClick={() => void run(call(host, 'session.return', { session, seq: s.reply!.seq }).then(keep))}
              >
                {t('sub.back')}
              </button>
            )}
            <button
              className="sm"
              disabled={off}
              onClick={() => void run(keep())}
            >
              {t('btw.keep')}
            </button>
            <button
              className="sm"
              onClick={() => a.open(k)}
            >
              {t('btw.open')}
            </button>
            <button
              className="sm"
              disabled={off}
              onClick={dismiss}
            >
              {t('btw.dismiss')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function Asides({ m, a }: { m: AsideModel; a: AsideActions }) {
  const [shown, setShown] = useState<string | null>(null) // the one opened by a click; none: the newest
  const ks = m.asides.map((s) => key(m.host, s.id))
  const open = ks.includes(shown ?? '') ? shown : ks.at(-1)
  return (
    <div className="asides">
      {ks.map((k) => (
        <AsideCard
          key={k}
          k={k}
          fold={k !== open}
          unfold={() => setShown(k)}
          m={m}
          a={a}
        />
      ))}
    </div>
  )
}

export const asideCards = (m: AsideModel, a: AsideActions) =>
  m.asides.length > 0 && (
    <Asides
      m={m}
      a={a}
    />
  )

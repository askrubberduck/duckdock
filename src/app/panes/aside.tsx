/** @jsxImportSource react */
// The /btw cards under the open chat's transcript: its asides (Session.aside), each its question and hostd's reply.
// None is a message of the chat. The newest shows open, the older fold into a row each.
import { useState } from 'react'

import { AGENT_NAME } from '../../client/look.ts'
import { run } from '../../client/notices.ts'
import { key, type Key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { midTurn, type Session } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { since } from '../chat-rows.tsx'
import { useRow } from '../hooks/use-slice.ts'
import { Markdown } from '../markdown.tsx'
import type { Overlay } from '../overlay.ts'
import { Elapsed } from '../ui/elapsed.tsx'
import { IconButton } from '../ui/ui.tsx'

type AsideModel = { host: string; asides: Session[]; connected: boolean }
type AsideActions = { call: WsClient['call']; open: (k: Key) => void; setOverlay: (o: Overlay) => void }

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
    on = midTurn(s.status),
    off = !m.connected
  // it deletes the session, its answer with it, and stops a turn under way: asked first, as a chat's Remove
  const dismiss = () =>
    a.setOverlay({
      k: 'confirm',
      text: t('btw.dismissAsk'),
      label: t('btw.dismiss'),
      act: () => run(call(host, 'session.remove', { session })),
    })
  const time = on && s.activeAt !== undefined && <Elapsed from={since(s.activeAt)} />
  if (fold)
    return (
      <div className="decision settled hrow">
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
      className="decision aside"
      role="group"
      aria-label={t('btw.title')}
    >
      <div className="decision-head">
        <span className="decision-title grow">
          <span className="decision-role">⑂ {t('btw.title')}</span>
          <span className="muted">{AGENT_NAME[s.agent]}</span>
        </span>
        {time}
        <IconButton
          icon="x"
          label={t('btw.dismiss')}
          disabled={off}
          onClick={dismiss}
        />
      </div>
      <div className="muted">{q}</div>
      {s.reply && <Markdown text={s.reply.text} />}
      <div className="muted">{t('btw.tip')}</div>
      {!on && (
        <div className="decision-actions">
          <input
            className="input grow"
            value={text}
            placeholder={t('btw.follow')}
            aria-label={t('btw.follow')}
            disabled={off}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && (e.preventDefault(), follow())}
          />
          <>
            {s.reply && (
              <button
                className="btn sm"
                disabled={off}
                onClick={() => void run(call(host, 'session.return', { session, seq: s.reply!.seq }).then(keep))}
              >
                {t('sub.back')}
              </button>
            )}
            <button
              className="btn sm"
              disabled={off}
              onClick={() => void run(keep())}
            >
              {t('btw.keep')}
            </button>
            <button
              className="btn sm"
              onClick={() => a.open(k)}
            >
              {t('btw.open')}
            </button>
            <button
              className="btn sm"
              disabled={off}
              onClick={dismiss}
            >
              {t('btw.dismiss')}
            </button>
          </>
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
    <div className="vstack gap-1">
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

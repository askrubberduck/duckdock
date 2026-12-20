/** @jsxImportSource react */
// A kit's run that asks a question (kitAsk): its last lines, quick answers from the last line (askChoices), an answer
// typed, the terminal where there is one, and how long it waits. Settings › Kits' host row and Prepare server's run.
import { useState } from 'react'

import { askChoices, kitAsk } from '../client/kit-look.ts'
import { t } from '../i18n/index.ts'
import { Elapsed } from './ui/elapsed.tsx'
import { unsent } from './unsent.ts'

export function KitAsk({
  q,
  send,
  term,
}: {
  q: NonNullable<ReturnType<typeof kitAsk>>
  send: (text: string) => Promise<boolean>
  term?: () => void
}) {
  const [v, setV] = useState('')
  const [busy, setBusy] = useState(false)
  const go = (text: string) => (
    setBusy(true),
    void send(text).then((ok) => (setBusy(false), ok && setV(text === v ? unsent(v) : '')))
  )
  const [before, after = ''] = t('ke.q.waits', { t: '\0' }).split('\0')
  return (
    <div className="decision question ke-ask">
      <span>
        <b>{t('kits.state.asks', { tool: q.name })}</b> · {t('ke.q.hint')}
      </span>
      <pre className="log q">{q.ask.text}</pre>
      {askChoices(q.ask.text).length > 0 && (
        <div className="decision-actions">
          {askChoices(q.ask.text).map(([val, label]) => (
            <button
              key={val}
              className="btn sm"
              disabled={busy}
              onClick={() => go(val)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="hrow">
        <input
          className="input mono grow"
          value={v}
          aria-label={t('ke.q.answer')}
          placeholder={t('ke.q.answer')}
          spellCheck={false}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !busy && go(v)}
        />
        <button
          // the main answer once typed; empty it sends a bare Enter (the prompt's default), no more than the choices
          className={`btn sm${v ? ' solid' : ''}`}
          disabled={busy}
          onClick={() => go(v)}
        >
          {t('ke.q.send')}
        </button>
        {term && (
          <button
            className="btn sm ghost"
            onClick={term}
          >
            {t('install.openTerm')}
          </button>
        )}
      </div>
      <span className="xs muted">
        {before}
        <Elapsed from={q.ask.at} />
        {after}
      </span>
    </div>
  )
}

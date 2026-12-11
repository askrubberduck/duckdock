/** @jsxImportSource react */
// A kit's run that asks a question (kitAsk): its last lines, quick answers from the last line (askChoices), an answer
// typed, the terminal where there is one, and how long it waits. Settings › Kits' host row and Prepare server's run.
import { useState } from 'react'

import { askChoices, kitAsk } from '../client/kit-look.ts'
import { t } from '../i18n/index.ts'
import { Elapsed } from './ui/elapsed.tsx'

export function KitAsk({
  q,
  send,
  term,
}: {
  q: NonNullable<ReturnType<typeof kitAsk>>
  send: (text: string) => Promise<unknown>
  term?: () => void
}) {
  const [v, setV] = useState('')
  const [busy, setBusy] = useState(false)
  const go = (text: string) => (setBusy(true), void send(text).finally(() => (setBusy(false), setV(''))))
  const [before, after = ''] = t('ke.q.waits', { t: '\0' }).split('\0')
  return (
    <div className="fix warn ke-ask">
      <span className="hint">
        <b>{t('kits.state.asks', { tool: q.name })}</b> · {t('ke.q.hint')}
      </span>
      <pre className="log q">{q.ask.text}</pre>
      {askChoices(q.ask.text).length > 0 && (
        <div className="row-actions">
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
      <div className="tools-bar">
        <input
          className="input mono"
          value={v}
          aria-label={t('ke.q.answer')}
          placeholder={t('ke.q.answer')}
          spellCheck={false}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !busy && go(v)}
        />
        <button
          className="btn sm solid"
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
      <span className="hint muted">
        {before}
        <Elapsed from={q.ask.at} />
        {after}
      </span>
    </div>
  )
}

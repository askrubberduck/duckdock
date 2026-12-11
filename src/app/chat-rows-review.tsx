/** @jsxImportSource react */
// The chat's review card and what its findings do (the context the feed's provider sets).

import { createContext, useContext, useState } from 'react'

import {
  AGENT_NAME,
  FINDING_GLYPH,
  findingNote,
  reviewMeta as meta,
  reviewVerdict as verdictOf,
} from '../client/look.ts'
import { t, tn } from '../i18n/index.ts'
import { type Review } from '../protocol.ts'
import { HostDown } from './chat-cards.tsx'
import { type Link } from './chat-rows.tsx'
import { Icon } from './ui/icons.tsx'

// What a review card does (main.tsx): a finding's file opens the diff there; dismiss asks workspace.review_dismiss.
export const ReviewAct = createContext<
  { open: (path: string) => void; dismiss: (finding: string, reason: string) => Promise<unknown> } | undefined
>(undefined)

// The chat's review: its latest round in full (criteria, findings and their states), the rounds before as a line each.
export function ReviewCard({ v, link }: { v: Review; link?: Link }) {
  const act = useContext(ReviewAct),
    off = useContext(HostDown)
  const [asking, setAsking] = useState<string | null>(null),
    [reason, setReason] = useState('')
  const last = v.rounds.at(-1)
  if (!last) return null
  const l = link?.(last.reviewer)
  const findings = v.rounds.flatMap((r) => r.findings)
  return (
    <div className={`card tight review-card${last.pass === false ? ' bad' : last.pass ? ' ok' : ''}`}>
      <div className="review-head">
        <b>{verdictOf(last)}</b> · {t('review.by', { agent: AGENT_NAME[last.agent] })}
        {l?.open && (
          <>
            {' '}
            ·{' '}
            <button
              className="link"
              onClick={l.open}
            >
              {t('review.open')}
            </button>
          </>
        )}
      </div>
      <div className="review-meta dim small mono">{meta(last)}</div>
      {last.pass !== null
        && last.criteria.map((c) => (
          <div
            key={c.id}
            className={`review-c small${c.pass ? ' dim' : ' err'}`}
          >
            <Icon
              name={c.pass ? 'check' : 'x'}
              size={12}
            />{' '}
            {c.id} {c.text}
            {c.evidence && <span className="dim"> — {c.evidence}</span>}
          </div>
        ))}
      {last.notes && <div className="small dim">{last.notes}</div>}
      {findings.map((f) => (
        <div
          key={f.id}
          className={`review-f small mono${f.state !== 'open' ? ' dim' : ''}`}
        >
          {FINDING_GLYPH[f.state]}{' '}
          <button
            className="link"
            onClick={() => act?.open(f.file)}
          >
            {f.file}:{f.line}
          </button>{' '}
          {f.text}
          {f.state !== 'open' && <span> · {findingNote(f)}</span>}
          {f.state === 'open' && act && asking !== f.id && (
            <>
              {' '}
              <button
                className="sm"
                disabled={off}
                onClick={() => (setAsking(f.id), setReason(''))}
              >
                {t('review.dismiss')}
              </button>
            </>
          )}
          {asking === f.id && act && (
            <form
              className="review-why"
              onSubmit={(e) => (
                e.preventDefault(),
                reason.trim() && void act.dismiss(f.id, reason.trim()).then(() => setAsking(null))
              )}
            >
              <input
                autoFocus
                value={reason}
                aria-label={t('review.reason')}
                placeholder={t('review.reason')}
                onChange={(e) => setReason(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setAsking(null)}
              />
              <button
                className="sm primary"
                disabled={off || !reason.trim()}
              >
                {t('review.dismiss')}
              </button>
            </form>
          )}
        </div>
      ))}
      {last.pass !== null && !findings.length && <div className="small dim">{t('review.none')}</div>}
      {v.rounds
        .slice(0, -1)
        .reverse()
        .map((r) => (
          <div
            key={r.round}
            className="review-meta dim small mono"
          >
            {meta(r)} · {verdictOf(r)} · {tn('review.findings', r.findings.length)}
          </div>
        ))}
    </div>
  )
}

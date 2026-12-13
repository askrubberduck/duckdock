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
  const tone = last.pass === false ? 'err' : last.pass ? 'ok' : 'muted'
  return (
    <div className="rev-box">
      <div className="rev-head">
        <span className="hrow gap-3 flex-wrap">
          <b className={tone}>{verdictOf(last)}</b>
          <b>{t('review.by', { agent: AGENT_NAME[last.agent] })}</b>
          <span className="meta">{meta(last)}</span>
        </span>
        {l?.open && (
          <button
            className="link xs"
            onClick={l.open}
          >
            {t('review.open')}
          </button>
        )}
      </div>
      {last.pass !== null
        && last.criteria.map((c) => (
          <div
            key={c.id}
            className="rev-find"
          >
            <span className={c.pass ? 'ok' : 'err'}>{c.pass ? '✓' : '✕'}</span>
            <span className="rev-find-body">
              <span>
                <b className="xs">{c.id}</b> {c.text}
              </span>
              {c.evidence && <span className="xs muted">{c.evidence}</span>}
            </span>
          </div>
        ))}
      {last.notes && <div className="rev-find xs muted">{last.notes}</div>}
      {findings.map((f) => (
        <div
          key={f.id}
          className={`rev-find${f.state !== 'open' ? ' muted' : ''}`}
        >
          <span className="mono">{FINDING_GLYPH[f.state]}</span>
          <span className="rev-find-body">
            <span className="spread items-baseline">
              <span>{f.text}</span>
              <button
                className="link mono xs"
                onClick={() => act?.open(f.file)}
              >
                {`${f.file}:${f.line} `}
                <Icon
                  name="diff"
                  size={12}
                />
              </button>
            </span>
            {f.state !== 'open' && <span className="xs muted">{findingNote(f)}</span>}
            {asking === f.id && act && (
              <form
                className="hrow"
                onSubmit={(e) => (
                  e.preventDefault(),
                  reason.trim() && void act.dismiss(f.id, reason.trim()).then(() => setAsking(null))
                )}
              >
                <input
                  autoFocus
                  className="input sm grow"
                  value={reason}
                  aria-label={t('review.reason')}
                  placeholder={t('review.reason')}
                  onChange={(e) => setReason(e.target.value)}
                  onKeyDown={(e) => e.key === 'Escape' && setAsking(null)}
                />
                <button
                  className="btn solid sm"
                  disabled={off || !reason.trim()}
                >
                  {t('review.dismiss')}
                </button>
              </form>
            )}
          </span>
          {f.state === 'open' && act && asking !== f.id && (
            <button
              className="btn ghost sm"
              disabled={off}
              onClick={() => (setAsking(f.id), setReason(''))}
            >
              {t('review.dismiss')}
            </button>
          )}
        </div>
      ))}
      {last.pass !== null && !findings.length && <div className="rev-find xs muted">{t('review.none')}</div>}
      {v.rounds.length > 1 && (
        <div className="rev-foot">
          <span className="vstack gap-1">
            {v.rounds
              .slice(0, -1)
              .reverse()
              .map((r) => (
                <span
                  key={r.round}
                  className="meta"
                >
                  {meta(r)} · {verdictOf(r)} · {tn('review.findings', r.findings.length)}
                </span>
              ))}
          </span>
        </div>
      )}
    </div>
  )
}

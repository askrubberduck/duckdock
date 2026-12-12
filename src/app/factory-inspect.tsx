/** @jsxImportSource react */
// Factory's inspector (client/inspect.ts): a ticket card's details, and a release candidate's panel, fixed at the top
// right: its R1–R5 and the runs it joins.
import type { ReactNode } from 'react'

import { useReady, useReviews } from '../client/factory-reads.ts'
import { inspectHead, inspectOf, inspectReads, type InspectRow } from '../client/inspect.ts'
import { candidateFacts, candidateOf, factGlyph, factRole, releaseLine, short, titleOf } from '../client/lane.ts'
import { AGENT_NAME } from '../client/look.ts'
import { t } from '../i18n/index.ts'
import type { FactoryItem } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { Stages, type FactoryProject } from './factory-parts.tsx'
import { Popover } from './ui/menu.tsx'
import { IconButton, InBody } from './ui/ui.tsx'

// An act on a ticket (its card's buttons, its chip's menu) or a release (its panel's).
export type InspectAct = {
  label: string
  act: () => unknown
  title?: string
  danger?: boolean
  disabled?: boolean
  primary?: boolean // the act the row is waiting for
  cls?: string // the class it sets: the card shows these acts as one select
}

// the sections the head's facts already say
const IN_HEAD = new Set(['why', 'kind', 'class', 'agent', 'reviewer', 'blockers'])

// Fixed at the top right, 420 wide, in body (InBody).
function Panel({
  label,
  head,
  close,
  children,
  ...rest
}: {
  label: string
  head: ReactNode
  close: () => void
  children: ReactNode
}) {
  return (
    <InBody>
      <Popover
        anchor={(el) => ({ x: innerWidth - 16 - el.offsetWidth, y: 52 })}
        close={close}
        role="dialog"
        aria-label={label}
        className="inspector fac-insp"
        {...rest}
      >
        <div className="insp-head">
          <div className="grow">{head}</div>
          <IconButton
            icon="x"
            label={t('settings.close')}
            onClick={close}
          />
        </div>
        <div className="insp-body">{children}</div>
      </Popover>
    </InBody>
  )
}
const Row = ({ r }: { r: InspectRow }) => (
  <div className="line-row dense">
    <span className="muted">{r.label}</span>
    <span className={r.tone}>
      {r.mark && <b>{r.mark} </b>}
      {r.agent && <span className={`agent-glyph a-${r.agent}`}>{`◆ ${AGENT_NAME[r.agent]} `}</span>}
      {r.text}
    </span>
  </div>
)
const Acts = ({ acts }: { acts: InspectAct[] }) =>
  acts.length > 0 && (
    <div
      className="hrow flex-wrap gap-2"
      role="group"
      aria-label={t('factory.insp.acts')}
      data-acts
    >
      {acts.map((x) => (
        <button
          key={x.label}
          className={`btn sm${x.primary ? ' solid' : ''}${x.danger ? ' danger' : ''}`}
          title={x.title}
          disabled={x.disabled}
          onClick={() => x.act()}
        >
          {x.label}
        </button>
      ))}
    </div>
  )

// A ticket card's details (its details ›): its facts a row each (inspectHead), then its sections (views, readiness,
// criteria, reviews, merge, release, path), read while it is open.
export function InspectBody({
  client,
  p,
  i,
  model,
}: {
  client: WsClient
  p: FactoryProject
  i: FactoryItem
  model?: string | null // its builder chat's
}) {
  const got = inspectReads(i, useReady(client, p.host, i.project, i.key)?.v, useReviews(client, p.host, i)?.v)
  const d = {
    items: p.items,
    log: p.log,
    decisions: p.decisions,
    config: p.config,
    ...got,
    now: Date.now(),
  }
  const head = inspectHead(i, {
      ...d,
      where: t('factory.insp.where', { project: p.name, host: p.host }),
      ...(p.config?.product?.goal && { goal: p.config.product.goal }),
      model,
    }),
    secs = inspectOf(i, d).filter((s) => !IN_HEAD.has(s.id))
  return (
    <div
      className="vstack gap-3"
      data-insp={i.key}
    >
      <div className="mono xs muted">{head.line}</div>
      <div className="muted">{head.why}</div>
      <div data-kv>
        {head.kv.map((r) => (
          <Row
            key={r.label}
            r={r}
          />
        ))}
      </div>
      {secs.map((s) => (
        <div
          key={s.id}
          data-sec={s.id}
        >
          <div className="section-label">{t(`factory.insp.${s.id}`)}</div>
          <div>
            {s.note && <div className="xs">{s.note}</div>}
            {s.inline ? (
              <div className="hstack flex-wrap gap-2 xs">
                {s.rows.map((r) => (
                  <span
                    key={r.label}
                    className={r.tone}
                  >
                    {r.mark} {r.label}
                  </span>
                ))}
              </div>
            ) : (
              s.rows.map((r, n) => (
                <div
                  key={n}
                  className={`crit${r.tone ? ` ${r.tone}` : ''}`}
                >
                  {r.mark && <b>{r.mark}</b>}
                  {r.label && <span className="muted">{r.label}</span>}
                  <span>
                    {r.text}
                    {r.agent && <span className={`agent-glyph a-${r.agent}`}>{` ${AGENT_NAME[r.agent]}`}</span>}
                  </span>
                </div>
              ))
            )}
            {s.stages && (
              <Stages
                s={s.stages.s}
                config={s.stages.config}
              />
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

// A project's release candidate: its tag and sha, what it waits for, R1–R5 a row each, then the runs it joins; Sign
// off while R5 waits for the human. A fact's words are its wait's, hostd's, on the line above.
export function ReleaseInspect({ p, acts, close }: { p: FactoryProject; acts: InspectAct[]; close: () => void }) {
  const runs = candidateOf(p.items),
    rl = p.releases,
    sha = rl?.sha ?? p.signoff,
    line = releaseLine(runs[0]?.releaseWhy)
  return (
    <Panel
      label={`${t('factory.insp.title')} · ${rl?.next ?? t('factory.rel.candidate')}`}
      head={
        <>
          <div className="mono xs muted">
            [factory.release] · {p.name} · {p.host}
          </div>
          <b>
            {rl?.next ? t('factory.rel.candidateOf', { tag: rl.next }) : t('factory.rel.candidate')}
            {sha && ` · ${short(sha)}`}
          </b>
        </>
      }
      close={close}
      data-insp-rel={p.id}
    >
      {line && <div className="muted">{line === 'hold' ? t('factory.rel.hold') : line}</div>}
      <Acts acts={acts} />
      <div data-sec="facts">
        <div className="section-label">{t('factory.rel.facts')}</div>
        <div>
          {candidateFacts(runs, p.signoff).map((f) => (
            <div
              key={f.id}
              className={`crit ${factRole(f)}`}
            >
              <b>{factGlyph(f)}</b>
              <span>{f.id}</span>
            </div>
          ))}
        </div>
      </div>
      <div data-sec="runs">
        <div className="section-label">{t('factory.rel.runs')}</div>
        <div>
          {runs.map((i) => (
            <div
              key={i.key}
              className="crit"
            >
              <span className="muted">{i.key}</span>
              <span>
                {titleOf(i)} · {t(`factory.state.${i.state}`)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </Panel>
  )
}

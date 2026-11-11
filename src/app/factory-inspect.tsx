/** @jsxImportSource react */
// Factory › Line: the inspector (client/inspect.ts), fixed at the top right: a row's head (key · kind → state · pips,
// why it exists), its facts a row each (inspectHead), its acts (the row's, its $ among the facts), then its sections
// (views, readiness, criteria, reviews, merge, release, path); a release candidate's (rel:): its R1–R5 and the runs it
// joins. A row's facts and review rounds are read while it is open.
import { useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { inspectData, inspectDone, inspectHead, inspectOf, type InspectRow } from '../client/inspect.ts'
import { candidateFacts, candidateOf, factGlyph, factRole, releaseLine, short, titleOf } from '../client/lane.ts'
import { usePolled } from '../client/ticket-lane.ts'
import { t } from '../i18n/index.ts'
import type { FactoryItem } from '../protocol.ts'
import { Stages, type FactoryProject } from './factory-parts.tsx'
import type { Client } from './modals.tsx'
import { Popover } from './ui/menu.tsx'

// An inspector act: a row's menu item as a button (primary: the one its card used to show).
export type InspectAct = {
  label: string
  act: () => unknown
  title?: string
  danger?: boolean
  disabled?: boolean
  primary?: boolean // the act the row is waiting for
}

// the sections the head's facts already say
const IN_HEAD = new Set(['why', 'kind', 'class', 'agent', 'reviewer', 'blockers'])

// Fixed at the top right, 420 wide, in body as Menu's (an ancestor's mask or transform clips even a fixed popover); no
// document: a server render (tests).
function Panel({ label, close, children, ...rest }: { label: string; close: () => void; children: ReactNode }) {
  const portal = (x: ReactNode) => (globalThis.document ? createPortal(x, document.body) : x)
  return portal(
    <Popover
      anchor={(el) => ({ x: innerWidth - 16 - el.offsetWidth, y: 52 })}
      close={close}
      role="dialog"
      aria-label={label}
      className="fac-insp"
      {...rest}
    >
      <button
        className="fac-insp-x mono"
        aria-label={t('settings.close')}
        onClick={close}
      >
        {t('factory.insp.esc')}
      </button>
      {children}
    </Popover>,
  )
}
const Row = ({ r }: { r: InspectRow }) => (
  <>
    <span className="dim">{r.label}</span>
    <span className={r.tone}>
      {r.mark && <b>{r.mark} </b>}
      {r.agent && <span className={`agent-glyph a-${r.agent}`}>{`◆ ${r.agent} `}</span>}
      {r.text}
    </span>
  </>
)
const Acts = ({ acts }: { acts: InspectAct[] }) =>
  acts.length > 0 && (
    <div
      className="fac-insp-acts"
      role="group"
      aria-label={t('factory.insp.acts')}
      data-acts
    >
      {acts.map((x) => (
        <button
          key={x.label}
          className={`sm${x.primary ? ' primary' : ''}${x.danger ? ' danger' : ''}`}
          title={x.title}
          disabled={x.disabled}
          onClick={() => x.act()}
        >
          {x.label}
        </button>
      ))}
    </div>
  )

export function Inspect({
  client,
  p,
  i,
  model,
  acts,
  close,
}: {
  client: Client
  p: FactoryProject
  i: FactoryItem
  model?: string | null // its builder chat's
  acts: InspectAct[]
  close: () => void
}) {
  useEffect(() => () => inspectDone(p.host, i), [`${p.host}/${p.id}/${i.key}/${i.run}`]) // closed: read afresh next time
  const [got] = usePolled(() => inspectData(client.call, p.host, i), `${p.host}/${p.id}/${i.key}/${i.run}`)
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
    <Panel
      label={`${t('factory.insp.title')} · ${i.key}`}
      close={close}
      data-insp={i.key}
    >
      <div className="mono dim small">{head.line}</div>
      <h3>{titleOf(i)}</h3>
      <div className="dim small">{head.why}</div>
      <div
        className="fac-insp-kv"
        data-kv
      >
        {head.kv.map((r) => (
          <Row
            key={r.label}
            r={r}
          />
        ))}
      </div>
      <Acts acts={acts} />
      {secs.map((s) => (
        <div
          key={s.id}
          className="fac-insp-sec"
          data-sec={s.id}
        >
          <div className="fac-insp-l dim">{t(`factory.insp.${s.id}`)}</div>
          <div className="fac-insp-v">
            {s.note && <div>{s.note}</div>}
            {s.inline ? (
              <div className="fac-insp-fs">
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
                  className={`fac-insp-r ${r.tone ?? ''}`}
                >
                  {r.mark && <b>{r.mark}</b>}
                  {r.label && <span className="dim">{r.label}</span>}
                  <span>
                    {r.text}
                    {r.agent && <span className={`agent-glyph a-${r.agent}`}>{` ${r.agent}`}</span>}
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
    </Panel>
  )
}

// A project's release candidate: its tag and sha, what it waits for, R1–R5 a row each, then the runs it joins; Sign
// off while R5 waits for the human. A fact's words are its wait's, hostd's, on the line above.
export function ReleaseInspect({ p, acts, close }: { p: FactoryProject; acts: InspectAct[]; close: () => void }) {
  const runs = candidateOf(p.items),
    rl = p.releases,
    sha = rl?.sha ?? p.signoff,
    line = releaseLine(runs[0]?.releaseWait)
  return (
    <Panel
      label={`${t('factory.insp.title')} · ${rl?.next ?? t('factory.rel.candidate')}`}
      close={close}
      data-insp-rel={p.id}
    >
      <div className="mono dim small">
        [factory.release] · {p.name} · {p.host}
      </div>
      <h3>
        {rl?.next ? t('factory.rel.candidateOf', { tag: rl.next }) : t('factory.rel.candidate')}
        {sha && ` · ${short(sha)}`}
      </h3>
      {line && <div className="dim small">{line === 'hold' ? t('factory.rel.hold') : line}</div>}
      <Acts acts={acts} />
      <div
        className="fac-insp-sec"
        data-sec="facts"
      >
        <div className="fac-insp-l dim">{t('factory.rel.facts')}</div>
        <div className="fac-insp-v">
          {candidateFacts(runs, p.signoff).map((f) => (
            <div
              key={f.id}
              className={`fac-insp-r ${factRole(f)}`}
            >
              <b>{factGlyph(f)}</b>
              <span>{f.id}</span>
            </div>
          ))}
        </div>
      </div>
      <div
        className="fac-insp-sec"
        data-sec="runs"
      >
        <div className="fac-insp-l dim">{t('factory.rel.runs')}</div>
        <div className="fac-insp-v">
          {runs.map((i) => (
            <div
              key={i.key}
              className="fac-insp-r"
            >
              <span className="dim">{i.key}</span>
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

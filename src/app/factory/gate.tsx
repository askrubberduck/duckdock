/** @jsxImportSource react */
// Factory › a proposal at the gate (the ticket card's answer form): its untrusted text, kind and class, why it is here,
// and the human's verdict on it.
import type { GatePicks } from '../../client/domains/answers.ts'
import { foremanOf } from '../../client/factory/foreman.ts'
import { checkedRows } from '../../client/factory/gate.ts'
import { CLASS_NAMES, gateVerdicts, whyLine } from '../../client/factory/lane.ts'
import { kindsFor } from '../../client/tickets/edit.ts'
import { kindName, t } from '../../i18n/index.ts'
import { waitIdOf, type FactoryItem, type GateVerdict } from '../../protocol.ts'
import { Link } from '../chat/markdown.tsx'
import { kbd } from '../keys.ts'
import { WriteRows } from './enqueue.tsx'
import { ForemanCard } from './foreman.tsx'
import { type FactoryProject } from './parts.tsx'

export type GateEntry = { p: FactoryProject; i: FactoryItem; k: string }
type GateActions = {
  pick: (x: GateEntry, p: GatePicks) => void
  prim: (f: () => unknown) => () => unknown
  note: (
    k: string,
    wait: string | undefined,
  ) => { value?: string; onChange: (e: { target: { value: string } }) => void }
  where: (p: FactoryProject) => string
  verdict: (x: GateEntry, v: GateVerdict) => unknown
  ask: (x: GateEntry, text: string) => Promise<unknown>
}

export const gateForm = (g: GateEntry, picks: GatePicks, { pick, prim, note, where, verdict, ask }: GateActions) => {
  const f = g.i.writes ? null : foremanOf(g.i),
    draft = f?.pick === 'clarify' ? f.note : undefined,
    main = f?.pick ?? 'go',
    Field = draft ? 'textarea' : 'input', // a draft is read before it goes: whole
    off = picks.off ?? [],
    kind = picks.kind ?? g.i.kind,
    cls = picks.class ?? g.i.class,
    checked = checkedRows(g.i, off),
    typed = note(g.k, waitIdOf(g.i, 'go'))
  return (
    <div
      className="vstack gap-3"
      data-gate={g.i.key}
    >
      {g.i.writes ? (
        <WriteRows
          ws={g.i.writes}
          off={off}
          toggle={(n) => pick(g, { off: off.includes(n) ? off.filter((x) => x !== n) : [...off, n] })}
        />
      ) : (
        <div className="vstack gap-1">
          <span className="meta warn">{t('factory.untrusted')}</span>
          <div className="output">
            <pre>{g.i.prompt}</pre>
          </div>
        </div>
      )}
      {/* a ticket's kind is its Kind line; an FP-<n>'s the human's here; a write batch has none */}
      {!g.i.writes && (
        <div className="vstack gap-1 items-start">
          <span className="section-label">{t('factory.kind')}</span>
          {g.i.url ? (
            <div>
              {kindName(g.i.kind)}{' '}
              <Link
                className="link"
                href={g.i.url}
                kind="git"
                host={g.p.host}
              >
                {t('factory.openTicket')}
              </Link>
            </div>
          ) : (
            <div
              className="seg flex-wrap"
              role="group"
              data-choices
            >
              {kindsFor(g.p.config).map((x) => (
                <button
                  key={x}
                  className={kind === x ? 'on' : undefined}
                  aria-pressed={kind === x}
                  onClick={() => pick(g, { kind: x })}
                >
                  {kindName(x)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {!g.i.writes && (
        <div className="vstack gap-1 items-start">
          <span className="section-label">{t('factory.class')}</span>
          <div
            className="seg flex-wrap"
            role="group"
            data-choices
          >
            {CLASS_NAMES.map((x) => (
              <button
                key={x}
                className={cls === x ? 'on' : undefined}
                data-class={x}
                aria-pressed={cls === x}
                onClick={() => pick(g, { class: x })}
              >
                {x}
              </button>
            ))}
          </div>
        </div>
      )}
      {f && (
        <ForemanCard
          key={f.id}
          f={f}
          i={g.i}
          go={() => {}}
          amend={() => {}}
          prim={(x) => x}
          note={null}
          ask={(text) => ask(g, text)}
        />
      )}
      <Field
        className="input"
        aria-label={t('factory.note')}
        placeholder={t('factory.note')}
        {...typed}
        value={typed.value ?? draft ?? ''}
      />
      <div className="vstack">
        <div
          className="hrow flex-wrap gap-1"
          data-verdicts
        >
          {gateVerdicts(g.i).map((v) => (
            <button
              key={v}
              className={v === 'kill' ? 'btn danger sm' : v === main ? 'btn sm solid' : 'btn sm'}
              onClick={v === main ? prim(() => verdict(g, v)) : () => verdict(g, v)}
            >
              {t(`factory.${v}`)}
              <kbd>{v === main ? kbd('↵') : v[0]!.toUpperCase()}</kbd>
            </button>
          ))}
          <span className="grow" />
          {g.i.writes && (
            <span className="muted">{t('factory.writes.checked', { n: checked.length, of: g.i.writes.length })}</span>
          )}
          <button
            className={main === 'go' ? 'btn sm solid' : 'btn sm'}
            disabled={!!g.i.writes && !checked.length}
            onClick={main === 'go' ? prim(() => verdict(g, 'go')) : () => verdict(g, 'go')}
          >
            {t(g.i.writes ? 'factory.writes.apply' : 'factory.enqueue')}
            {main === 'go' && <kbd>{kbd('↵')}</kbd>}
          </button>
        </div>
        {!g.i.writes && <div className="muted">{t('factory.researchHint', { key: g.i.key })}</div>}
      </div>
      <div className="vstack gap-3">
        <div className="vstack gap-1">
          <span className="section-label">{t('factory.whyHere')}</span>
          <div>{g.i.writes ? [...new Set(g.i.writes.map((w) => w.why))].join('; ') : whyLine(g.i.why) || '—'}</div>
          {g.i.writes && g.i.why && <div className="muted">{whyLine(g.i.why)}</div>}
        </div>
        {g.i.writes && <div className="muted">{t('factory.writes.after')}</div>}
        {g.i.spawnedFrom && (
          <div>
            <span
              className="badge"
              data-link="from"
            >
              {t('factory.from', { key: g.i.spawnedFrom })}
            </span>
          </div>
        )}
        <div className="muted">{where(g.p)}</div>
      </div>
    </div>
  )
}

/** @jsxImportSource react */
// Factory › a proposal at the gate (the ticket card's answer form): its untrusted text, kind and class, why it is here,
// and the human's verdict on it.
import type { Dispatch, SetStateAction } from 'react'

import { CLASS_NAMES, gateVerdicts, whyLine } from '../client/lane.ts'
import { kindsFor } from '../client/ticket-edit.ts'
import { kindName, t } from '../i18n/index.ts'
import { waitIdOf, type FactoryItem, type FactoryKind, type GateVerdict } from '../protocol.ts'
import { WriteRows } from './factory-enqueue.tsx'
import { ViewButtons, type FactoryProject } from './factory-parts.tsx'
import { kbd } from './keys.ts'
import { Link } from './markdown.tsx'

export type GateEntry = { p: FactoryProject; i: FactoryItem; k: string }
type GateModel = {
  kinds: Record<string, FactoryKind>
  classes: Record<string, string>
  off: Record<string, number[]>
}
type GateActions = {
  setKinds: Dispatch<SetStateAction<Record<string, FactoryKind>>>
  setClasses: Dispatch<SetStateAction<Record<string, string>>>
  setOff: Dispatch<SetStateAction<Record<string, number[]>>>
  prim: (f: () => unknown) => () => unknown
  note: (k: string, wait: string | undefined) => { value: string; onChange: (e: { target: { value: string } }) => void }
  where: (p: FactoryProject) => string
  checked: (x: GateEntry) => number[]
  verdict: (x: GateEntry, v: GateVerdict) => unknown
}

export const gateForm = (
  g: GateEntry,
  { kinds, classes, off }: GateModel,
  { setKinds, setClasses, setOff, prim, note, where, checked, verdict }: GateActions,
) => (
  <div
    className="vstack gap-3"
    data-gate={g.i.key}
  >
    {g.i.writes ? (
      <WriteRows
        ws={g.i.writes}
        off={off[g.k] ?? []}
        toggle={(n) =>
          setOff({
            ...off,
            [g.k]: off[g.k]?.includes(n) ? off[g.k]!.filter((x) => x !== n) : [...(off[g.k] ?? []), n],
          })
        }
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
                className={(kinds[g.k] ?? g.i.kind) === x ? 'on' : undefined}
                aria-pressed={(kinds[g.k] ?? g.i.kind) === x}
                onClick={() => setKinds({ ...kinds, [g.k]: x })}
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
              className={(classes[g.k] ?? g.i.class) === x ? 'on' : undefined}
              data-class={x}
              aria-pressed={(classes[g.k] ?? g.i.class) === x}
              onClick={() => setClasses({ ...classes, [g.k]: x })}
            >
              {x}
            </button>
          ))}
        </div>
      </div>
    )}
    <input
      className="input"
      aria-label={t('factory.note')}
      placeholder={t('factory.note')}
      {...note(g.k, waitIdOf(g.i, 'go'))}
    />
    <div className="vstack">
      <div
        className="hrow flex-wrap gap-1"
        data-verdicts
      >
        {gateVerdicts(g.i).map((v) => (
          <button
            key={v}
            className={v === 'kill' ? 'btn danger sm' : 'btn sm'}
            onClick={() => verdict(g, v)}
          >
            {t(`factory.${v}`)}
            <kbd>{v[0]!.toUpperCase()}</kbd>
          </button>
        ))}
        <ViewButtons
          host={g.p.host}
          i={g.i}
          names={g.p.views}
        />
        <span className="grow" />
        {g.i.writes && (
          <span className="muted">{t('factory.writes.checked', { n: checked(g).length, of: g.i.writes.length })}</span>
        )}
        <button
          className="btn sm solid"
          disabled={!!g.i.writes && !checked(g).length}
          onClick={prim(() => verdict(g, 'go'))}
        >
          {t(g.i.writes ? 'factory.writes.apply' : 'factory.enqueue')}
          <kbd>{kbd('↵')}</kbd>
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

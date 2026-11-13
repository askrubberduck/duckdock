/** @jsxImportSource react */
// Factory › a proposal at the gate (the ticket card's answer form): its untrusted text, kind and class, why it is here,
// and the human's verdict on it.
import type { Dispatch, SetStateAction } from 'react'

import { classNames, whyLine } from '../client/lane.ts'
import { kindsFor } from '../client/ticket-edit.ts'
import { kindName, t } from '../i18n/index.ts'
import type { FactoryItem, FactoryKind } from '../protocol.ts'
import { WriteRows } from './factory-enqueue.tsx'
import { ViewButtons, type FactoryProject } from './factory-parts.tsx'
import { kbd } from './keys.ts'

export type GateEntry = { p: FactoryProject; i: FactoryItem; k: string }
export type GateModel = {
  kinds: Record<string, FactoryKind>
  classes: Record<string, string>
  off: Record<string, number[]>
}
export type GateActions = {
  setKinds: Dispatch<SetStateAction<Record<string, FactoryKind>>>
  setClasses: Dispatch<SetStateAction<Record<string, string>>>
  setOff: Dispatch<SetStateAction<Record<string, number[]>>>
  prim: (f: () => unknown) => () => unknown
  note: (k: string) => { value: string; onChange: (e: { target: { value: string } }) => void }
  where: (p: FactoryProject) => string
  checked: (x: GateEntry) => number[]
  verdict: (x: GateEntry, v: 'go' | 'clarify' | 'defer' | 'research' | 'kill') => Promise<void>
  verdicts: (x: GateEntry) => ('clarify' | 'defer' | 'kill' | 'research')[]
}

export const gateForm = (
  g: GateEntry,
  { kinds, classes, off }: GateModel,
  { setKinds, setClasses, setOff, prim, note, where, checked, verdict, verdicts }: GateActions,
) => (
  <div
    className="fac-gl"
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
      <div className="fac-quote">
        <span className="fac-untrusted">{t('factory.untrusted')}</span>
        <pre>{g.i.prompt}</pre>
      </div>
    )}
    {/* a ticket's kind is its Kind line; an FP-<n>'s the human's here; a write batch has none */}
    {!g.i.writes && (
      <div>
        <span className="fac-lab">{t('factory.kind')}</span>
        {g.i.url ? (
          <div>
            {kindName(g.i.kind)}{' '}
            <a
              className="link small"
              href={g.i.url}
              target="_blank"
              rel="noreferrer"
            >
              {t('factory.openTicket')}
            </a>
          </div>
        ) : (
          <div className="fac-choices">
            {kindsFor(g.p.config).map((x) => (
              <button
                key={x}
                className="fac-choice"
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
      <div>
        <span className="fac-lab">{t('factory.class')}</span>
        <div className="fac-choices">
          {classNames(g.p.config).map((x) => (
            <button
              key={x}
              className="fac-choice"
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
      aria-label={t('factory.note')}
      placeholder={t('factory.note')}
      {...note(g.k)}
    />
    <div className="fac-verd">
      <div
        className="fac-acts"
        data-verdicts
      >
        {verdicts(g).map((v) => (
          <button
            key={v}
            className="sm"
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
          <span className="dim small">
            {t('factory.writes.checked', { n: checked(g).length, of: g.i.writes.length })}
          </span>
        )}
        <button
          className="sm primary"
          disabled={!!g.i.writes && !checked(g).length}
          onClick={prim(() => verdict(g, 'go'))}
        >
          {t(g.i.writes ? 'factory.writes.apply' : 'factory.enqueue')}
          <kbd>{kbd('↵')}</kbd>
        </button>
      </div>
      {!g.i.writes && <div className="dim small">{t('factory.researchHint', { key: g.i.key })}</div>}
    </div>
    <div className="fac-gr">
      <div>
        <span className="fac-lab">{t('factory.whyHere')}</span>
        <div>{g.i.writes ? [...new Set(g.i.writes.map((w) => w.why))].join('; ') : whyLine(g.i.why) || '—'}</div>
        {g.i.writes && g.i.why && <div className="dim small">{whyLine(g.i.why)}</div>}
      </div>
      {g.i.writes && <div className="dim small">{t('factory.writes.after')}</div>}
      {g.i.spawnedFrom && (
        <div>
          <span
            className="badge fac-link"
            data-link="from"
          >
            {t('factory.from', { key: g.i.spawnedFrom })}
          </span>
        </div>
      )}
      <div className="dim small">{where(g.p)}</div>
    </div>
  </div>
)

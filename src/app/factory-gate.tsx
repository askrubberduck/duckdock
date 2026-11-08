/** @jsxImportSource react */
// Factory › the Gate: one proposal at a time, its untrusted text, kind and class, and the human's verdict on it.
import type { Dispatch, SetStateAction } from 'react'

import { classNames, titleOf } from '../client/lane.ts'
import { ago } from '../client/store.ts'
import { kindsFor } from '../client/ticket-edit.ts'
import { kindName, t } from '../i18n/index.ts'
import type { FactoryItem, FactoryKind } from '../protocol.ts'
import { StatePip } from './chat-cards.tsx'
import { WriteRows } from './factory-enqueue.tsx'
import { ViewButtons, Kind, type FactoryProject } from './factory-parts.tsx'
import { kbd } from './keys.ts'
import type { Client } from './modals.tsx'
import { Empty } from './ui/ui.tsx'

export type GateModel = {
  client: Client
  err: string
  kinds: Record<string, FactoryKind>
  classes: Record<string, string>
  off: Record<string, number[]>
  gate: { p: FactoryProject; i: FactoryItem; k: string }[]
  g: { p: FactoryProject; i: FactoryItem; k: string } | undefined
}
export type GateActions = {
  setKinds: Dispatch<SetStateAction<Record<string, FactoryKind>>>
  setClasses: Dispatch<SetStateAction<Record<string, string>>>
  setOff: Dispatch<SetStateAction<Record<string, number[]>>>
  setGsel: Dispatch<SetStateAction<string>>
  act: (p: Promise<unknown>) => Promise<void>
  prim: (f: () => unknown) => () => unknown
  note: (k: string) => { value: string; onChange: (e: { target: { value: string } }) => void }
  where: (p: FactoryProject) => string
  checked: (x: { p: FactoryProject; i: FactoryItem; k: string }) => number[]
  verdict: (
    x: { p: FactoryProject; i: FactoryItem; k: string },
    v: 'go' | 'clarify' | 'defer' | 'research' | 'kill',
  ) => Promise<void>
  verdicts: (x: { p: FactoryProject; i: FactoryItem; k: string }) => ('clarify' | 'defer' | 'kill' | 'research')[]
}

export const factoryGate = (
  { client, err, kinds, classes, off, gate, g }: GateModel,
  { setKinds, setClasses, setOff, setGsel, act, prim, note, where, checked, verdict, verdicts }: GateActions,
) =>
  !g ? (
    <div className="fac-body">
      <Empty>{t('factory.gateEmpty')}</Empty>
    </div>
  ) : (
    <div className={`fac-gatev${gate.length > 1 ? ' rail' : ''}`}>
      {gate.length > 1 && (
        <div
          className="fac-ilist"
          role="listbox"
          aria-label={t('factory.view.gate')}
        >
          {gate.map((x) => (
            <button
              key={x.k}
              role="option"
              aria-selected={x === g}
              className="fac-ii"
              data-row={`gate:${x.i.key}`}
              onClick={() => setGsel(x.k)}
            >
              <span className="h">
                <b className="mono">{x.i.key}</b>
                <Kind i={x.i} />
                <span className="age">{ago(Date.now() - x.i.updatedAt)}</span>
              </span>
              <span className="why">{x.i.reason ?? ''}</span>
              <span className="w">{where(x.p)}</span>
            </button>
          ))}
        </div>
      )}
      <div
        className="fac-gl"
        data-gate={g.i.key}
      >
        <div className="wsb-h">
          <Kind i={g.i} />
          <b className="mono">{g.i.key}</b>
          <span className="t">{titleOf(g.i)}</span>
          <StatePip state={g.i.state} />
        </div>
        {err && (
          <div
            className="err small"
            role="alert"
          >
            {err}
          </div>
        )}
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
              act={act}
              client={client}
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
      </div>
      <div className="fac-gr">
        <div>
          <span className="fac-lab">{t('factory.whyHere')}</span>
          <div>{g.i.writes ? [...new Set(g.i.writes.map((w) => w.why))].join('; ') : (g.i.reason ?? '—')}</div>
          {g.i.writes && g.i.reason && <div className="dim small">{g.i.reason}</div>}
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

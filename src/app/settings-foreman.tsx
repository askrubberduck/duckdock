/** @jsxImportSource react */
// A project's Factory tab: who takes each decision of its line, its limits, and what the other layers set.
import type { ReactNode } from 'react'

import {
  factName,
  fixedHint,
  fixedName,
  fixedWord,
  type ForemanTab,
  type Key,
  keySet,
  levelWord,
  limitOf,
  limitWord,
} from '../client/foreman-settings.ts'
import { t } from '../i18n/index.ts'
import { FACTORY_DEFAULTS, FOREMAN_LEVELS } from '../protocol.ts'
import { chip } from './settings-host-factory.tsx'
import { AutoField, Err, Mark, Over, Row, Sec, useSave } from './settings-kit.tsx'
import { Icon } from './ui/icons.tsx'
import { Seg } from './ui/menu.tsx'

export function ForemanSec({
  tab,
  copy,
  inherit,
  write,
  off,
}: {
  tab: ForemanTab
  copy: string // the copy's name, whose own value may be over the repository's
  inherit: string // the link that gives an own value back (projectInherit)
  write: (patch: unknown) => Promise<unknown>
  off?: boolean
}) {
  const s = useSave()
  // A key's row: its control over the layer under it; the project file's value is read here and edited there.
  const row = <T,>(
    id: string,
    title: string,
    hint: string,
    k: Key<T>,
    word: (x: T) => string,
    control: (x: T) => ReactNode,
  ) => (
    <Row
      key={id}
      id={id}
      title={title}
      desc={
        <>
          {hint}
          {k.over !== undefined && (
            <>
              {' '}
              <span className="warn">{t('settings.project.overLocal', { copy, value: word(k.over) })}</span>
            </>
          )}
        </>
      }
      tag={chip(k.from)}
    >
      {k.byFile ? (
        <b>{word(k.value)}</b>
      ) : (
        <fieldset
          className="spawn-ctl"
          disabled={off || s.busy}
        >
          <Over
            own={k.own !== undefined}
            inherited={word(k.under)}
            label={title}
            words={{ own: t('settings.ownProject'), inherit }}
            onOwn={() => void s.go(() => write(keySet(k, k.under)))}
            onInherit={() => void s.go(() => write(keySet(k, null)))}
          >
            {control(k.own ?? k.under)}
          </Over>
        </fieldset>
      )}
    </Row>
  )
  return (
    <>
      {!tab.on && <div className="banner">{t('foreman.lineOff')}</div>}
      <Sec
        id="deciders"
        title={t('foreman.deciders')}
        head={
          <>
            <span className="grow" />
            <Mark s={s} />
          </>
        }
      >
        <Err e={s.err} />
        {tab.levels.map((k) =>
          row(
            `level-${k.kind}`,
            t(`foreman.kind.${k.kind}`),
            t(tab.noModel ? 'foreman.noModel' : `foreman.kind.${k.kind}Hint`),
            k,
            (x) => levelWord(tab, x),
            (x) => (
              <Seg
                name={`level-${k.kind}`}
                label={t(`foreman.kind.${k.kind}`)}
                value={x}
                options={FOREMAN_LEVELS.map((l) => ({ value: l, label: t(`foreman.level.${l}`) }))}
                onChange={(l) => void s.go(() => write(keySet(k, l)))}
              />
            ),
          ),
        )}
        {tab.fixed.map((x) => (
          <Row
            key={x.id}
            id={`fixed-${x.id}`}
            title={fixedName(x)}
            desc={fixedHint(x)}
            tag={x.from && chip(x.from)}
          >
            <span className="hrow gap-2">
              {!x.line && <Icon name="lock" />}
              <b>{fixedWord(x)}</b>
            </span>
          </Row>
        ))}
      </Sec>
      <Sec
        id="limits"
        title={t('foreman.limits')}
      >
        {tab.limits.map((k) =>
          row(k.id, t(`foreman.limit.${k.id}`), t(`foreman.limit.${k.id}Hint`), k, limitWord, (x) => (
            <span className="hrow gap-2">
              <AutoField
                label=""
                aria-label={t(`foreman.limit.${k.id}`)}
                name={k.id}
                type="number"
                min={0}
                disabled={x === false}
                value={x === false ? '' : String(x)}
                save={(v) => s.go(() => write(keySet(k, limitOf(v))))}
              />
              {k.id === 'weekUsd' && (
                <label className="hstack gap-1">
                  <input
                    className="cb"
                    type="checkbox"
                    checked={x === false}
                    onChange={(e) =>
                      void s.go(() =>
                        write(
                          keySet(k, e.target.checked ? false : k.under === false ? FACTORY_DEFAULTS.weekUsd : k.under),
                        ),
                      )
                    }
                  />{' '}
                  {t('foreman.limit.none')}
                </label>
              )}
            </span>
          )),
        )}
      </Sec>
      <Sec
        id="inEffect"
        title={t('foreman.facts')}
      >
        {tab.facts.map((x) => (
          <Row
            key={x.id}
            id={`fact-${x.id}`}
            title={factName(x.id)}
            tag={chip(x.from)}
          >
            <b>{x.value}</b>
          </Row>
        ))}
      </Sec>
    </>
  )
}

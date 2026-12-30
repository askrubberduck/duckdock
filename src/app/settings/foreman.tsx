/** @jsxImportSource react */
// A project's Factory tab: who takes each decision of its line, its limits, and what the other layers set.
import type { ReactNode } from 'react'

import {
  aloneWords,
  factName,
  failWords,
  fixedHint,
  fixedName,
  fixedWord,
  type ForemanTab,
  globsOf,
  globsWord,
  type Key,
  keySet,
  levelHint,
  levelWord,
  limitOf,
  limitWord,
  mergeNote,
  mergeWord,
  pastWords,
  weekWords,
} from '../../client/factory/foreman-settings.ts'
import { flip } from '../../client/kits/look.ts'
import { t } from '../../i18n/index.ts'
import { FACTORY_DEFAULTS, levelsOf, MERGES_ALONE, type Result } from '../../protocol.ts'
import { Icon } from '../ui/icons.tsx'
import { Seg, Toggles } from '../ui/menu.tsx'
import { chip } from './host-factory.tsx'
import { AutoField, Err, Mark, Over, Row, Sec, useSave } from './kit.tsx'

export function ForemanSec({
  tab,
  copy,
  inherit,
  write,
  past,
  off,
}: {
  tab: ForemanTab
  copy: string // the copy's name, whose own value may be over the repository's
  inherit: string // the link that gives an own value back (projectInherit)
  write: (patch: unknown) => Promise<unknown>
  past?: Result<'factory.foreman_past'> | null // none: not read yet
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
    went?: { text: string; rests?: string; over?: string },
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
          {(went?.rests || went?.over) && <span className="went warn">{went.rests || went.over}</span>}
          {went?.text && <span className="went">{went.text}</span>}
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
            levelHint(tab, k.kind, k.value),
            k,
            (x) => levelWord(tab, x),
            (x) => (
              <Seg
                name={`level-${k.kind}`}
                label={t(`foreman.kind.${k.kind}`)}
                value={x}
                options={levelsOf(k.kind).map((l) => ({ value: l, label: t(`foreman.level.${l}`) }))}
                onChange={(l) => void s.go(() => write(keySet(k, l)))}
              />
            ),
            pastWords(k.kind, k.value, past?.kinds[k.kind]),
          ),
        )}
      </Sec>
      <Sec
        id="merge"
        title={t('merge.title')}
        note={t('merge.hint')}
      >
        {mergeNote(tab) && <div className="banner">{mergeNote(tab)}</div>}
        {row('merge-alone', t('merge.alone'), t('merge.aloneHint'), tab.merge.alone, mergeWord, (x) => (
          <Seg
            name="merge-alone"
            label={t('merge.alone')}
            value={x}
            options={MERGES_ALONE.map((m) => ({ value: m, label: mergeWord(m) }))}
            onChange={(m) => void s.go(() => write(keySet(tab.merge.alone, m)))}
          />
        ))}
        {tab.merge.sizes.map((k) =>
          row(
            `merge-${k.id}`,
            t(`merge.size.${k.id}`),
            t('merge.lines'),
            k,
            String,
            (x) => (
              <AutoField
                label=""
                aria-label={t(`merge.size.${k.id}`)}
                name={`merge-${k.id}`}
                type="number"
                min={1}
                value={String(x)}
                save={(v) => s.go(() => write(keySet(k, limitOf(v))))}
              />
            ),
            aloneWords(past?.alone[k.id]),
          ),
        )}
        <Row
          id="merge-big"
          title={t('merge.big')}
          desc={t('merge.bigHint')}
        >
          <span className="hrow gap-2">
            <Icon name="lock" />
            <b>{t('foreman.level.human')}</b>
          </span>
        </Row>
        {row('protected', t('merge.protected'), t('merge.protectedHint'), tab.merge.protected, globsWord, (xs) => (
          <AutoField
            label=""
            aria-label={t('merge.protected')}
            name="protected"
            value={xs.join(', ')}
            save={(v) => s.go(() => write(keySet(tab.merge.protected, globsOf(v))))}
          />
        ))}
      </Sec>
      <Sec
        id="yours"
        title={t('foreman.yours')}
      >
        {tab.fixed
          .filter((x) => !x.line)
          .map((x) => (
            <Row
              key={x.id}
              id={`fixed-${x.id}`}
              title={fixedName(x)}
              desc={fixedHint(x)}
            >
              <span className="hrow gap-2">
                <Icon name="lock" />
                <b>{fixedWord(x)}</b>
              </span>
            </Row>
          ))}
      </Sec>
      <Sec
        id="learns"
        title={t('foreman.learns')}
      >
        {tab.scripts.names.length ? (
          row(
            'scripts',
            t('foreman.scripts'),
            t('foreman.scriptsHint'),
            tab.scripts,
            (xs) => xs.join(', ') || t('foreman.scripts.no'),
            (xs) => (
              <Toggles
                label={t('foreman.scripts')}
                on={xs}
                options={tab.scripts.names.map((x) => ({ value: x, label: x }))}
                onChange={(x) => void s.go(() => write(keySet(tab.scripts, flip(xs, x))))}
              />
            ),
            { text: '', over: failWords(past?.fails) },
          )
        ) : (
          <Row
            id="scripts"
            title={t('foreman.scripts')}
            desc={t('foreman.scriptsNone')}
          >
            {null}
          </Row>
        )}
      </Sec>
      <Sec
        id="limits"
        title={t('foreman.limits')}
      >
        {tab.limits.map((k) =>
          row(
            k.id,
            t(`foreman.limit.${k.id}`),
            t(`foreman.limit.${k.id}Hint`),
            k,
            limitWord,
            (x) => (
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
                            keySet(
                              k,
                              e.target.checked ? false : k.under === false ? FACTORY_DEFAULTS.weekUsd : k.under,
                            ),
                          ),
                        )
                      }
                    />{' '}
                    {t('foreman.limit.none')}
                  </label>
                )}
              </span>
            ),
            k.id === 'weekUsd' && past ? weekWords(tab, past.week) : undefined,
          ),
        )}
      </Sec>
      <Sec
        id="inEffect"
        title={t('foreman.facts')}
      >
        {tab.fixed
          .filter((x) => x.line)
          .map((x) => (
            <Row
              key={x.id}
              id={`fixed-${x.id}`}
              title={fixedName(x)}
              desc={fixedHint(x)}
              tag={x.from && chip(x.from)}
            >
              <b>{fixedWord(x)}</b>
            </Row>
          ))}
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

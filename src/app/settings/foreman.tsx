/** @jsxImportSource react */
// A project's Factory tab: what merges without the human, what is always theirs, the limits, what the other layers set,
// and the foreman's memory.
import { type ReactNode, useState } from 'react'

import {
  aloneWords,
  factName,
  fixedHint,
  fixedName,
  fixedWord,
  type ForemanTab,
  globsOf,
  globsWord,
  type Key,
  keySet,
  limitOf,
  limitWord,
  mergeNote,
  mergeWord,
  weekWords,
} from '../../client/factory/foreman-settings.ts'
import { foremanOwner, useNotes } from '../../client/notes.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { FACTORY_DEFAULTS, MERGES_ALONE, type ProjectId, type Result } from '../../protocol.ts'
import { NotesPanel } from '../notes.tsx'
import { Icon } from '../ui/icons.tsx'
import { Seg } from '../ui/menu.tsx'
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
  const s = useSave(),
    { minutes } = tab.merge
  // A key's row: its control over the layer under it; the project file's value is read here and edited there.
  const row = <T,>(
    id: string,
    title: string,
    hint: string,
    k: Key<T>,
    word: (x: T) => string,
    control: (x: T) => ReactNode,
    went?: { text: string; over?: string },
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
          {went?.over && <span className="went warn">{went.over}</span>}
          {went?.text && <span className="went">{went.text}</span>}
        </>
      }
      tag={chip(k.from, copy)}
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
        id="merge"
        title={t('merge.title')}
        note={t('merge.hint')}
        head={
          <>
            <span className="grow" />
            <Mark s={s} />
          </>
        }
      >
        <Err e={s.err} />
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
        {minutes
          && row('merge-minutes', t('merge.minutes'), t('merge.minutesHint'), minutes, String, (x) => (
            <AutoField
              label=""
              aria-label={t('merge.minutes')}
              name="merge-minutes"
              type="number"
              min={1}
              value={String(x)}
              save={(v) => s.go(() => write(keySet(minutes, limitOf(v))))}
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
              tag={x.from && chip(x.from, copy)}
            >
              <b>{fixedWord(x)}</b>
            </Row>
          ))}
        {tab.facts.map((x) => (
          <Row
            key={x.id}
            id={`fact-${x.id}`}
            title={factName(x.id)}
            tag={chip(x.from, copy)}
          >
            <b>{x.value}</b>
          </Row>
        ))}
      </Sec>
    </>
  )
}

// What the foreman keeps of the human's answers and orders in the project.
export function ForemanMemory({
  client,
  host,
  project,
}: {
  client: Pick<Client, 'call'>
  host: string
  project: ProjectId
}) {
  const [rev, setRev] = useState(0),
    notes = useNotes(client.call, host, foremanOwner(project), String(rev), () => setRev((n) => n + 1))
  return (
    <Sec
      id="memory"
      title={t('foreman.memory')}
    >
      <NotesPanel
        notes={notes}
        host={host}
        none={t('notes.noneForeman')}
      />
    </Sec>
  )
}

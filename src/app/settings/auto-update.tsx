/** @jsxImportSource react */
// The rule by which hostd updates a host's tools and agents itself (AutoUpdate), one row on three pages: a host's, its
// group's and every host's.
import { useEffect, useState } from 'react'

import { autoUpdateWord } from '../../client/look.ts'
import { t } from '../../i18n/index.ts'
import type { AutoUpdate } from '../../protocol.ts'
import { Seg } from '../ui/menu.tsx'
import { Err, Mark, Over, Row, useSave } from './kit.tsx'

const WINDOW = '03:00-06:00'
type Kind = 'off' | 'quiet' | 'at'
const kindOf = (v: AutoUpdate): Kind => (v === 'off' || v === 'quiet' ? v : 'at')

// The window's two times; saved once the focus leaves one, or on Enter: a half typed time is no time.
function Times({ value, save }: { value: string; save: (v: AutoUpdate) => unknown }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const [from = '', to = ''] = v.split('-')
  const commit = () => void (from && to ? v !== value && save(`${from}-${to}`) : setV(value))
  const field = (label: string, x: string, set: (x: string) => string) => (
    <input
      type="time"
      className="input mono"
      aria-label={label}
      value={x}
      onChange={(e) => setV(set(e.target.value))}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
  )
  return (
    <span className="hstack gap-1">
      {field(t('autoUpdate.from'), from, (x) => `${x}-${to}`)}
      <span className="muted">–</span>
      {field(t('autoUpdate.to'), to, (x) => `${from}-${x}`)}
    </span>
  )
}

// own: the page's own rule, none: inherited's, which over names (none: the top layer). save: null takes the own out.
export function AutoUpdateRow({
  own,
  inherited,
  over,
  disabled,
  save,
}: {
  own: AutoUpdate | undefined
  inherited?: AutoUpdate
  over?: { own: string; inherit: string }
  disabled?: boolean
  save: (v: AutoUpdate | null) => Promise<unknown>
}) {
  const s = useSave()
  const v = own ?? inherited ?? 'off',
    k = kindOf(v),
    shown = !over || own !== undefined
  const put = (x: AutoUpdate | null) => void s.go(() => save(x))
  const ctl = (
    <span className="hstack gap-2 flex-wrap">
      <Seg<Kind>
        name="auto-update"
        label={t('autoUpdate.title')}
        value={k}
        onChange={(x) => x !== k && put(x === 'at' ? WINDOW : x)}
        options={(['off', 'quiet', 'at'] as const).map((value) => ({
          value,
          label: t(value === 'at' ? 'autoUpdate.schedule' : `autoUpdate.${value}`),
          disabled: s.busy,
        }))}
      />
      {k === 'at' && (
        <Times
          value={v}
          save={put}
        />
      )}
    </span>
  )
  return (
    <fieldset
      className="host-page"
      disabled={disabled}
    >
      <Row
        id="autoUpdate"
        title={t('autoUpdate.title')}
        desc={t(`autoUpdate.hint.${k}`)}
        mark={<Mark s={s} />}
        wide={shown}
      >
        {over ? (
          <Over
            own={own !== undefined}
            inherited={autoUpdateWord(v)}
            label={t('autoUpdate.title')}
            words={over}
            onOwn={() => put(v)}
            onInherit={() => put(null)}
          >
            {ctl}
          </Over>
        ) : (
          ctl
        )}
      </Row>
      <Err e={s.err} />
    </fieldset>
  )
}

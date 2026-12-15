import { STATUS_DEFAULT, STATUS_FIELDS, type StatusField } from '../../client/prefs.ts'
import { t } from '../../i18n/index.ts'
import { C } from '../views.tsx'
import { type Item } from './pop.ts'

// xs with item i moved by one place; at an end, xs.
const moved = <T>(xs: T[], i: number, by: -1 | 1) => {
  const j = i + by
  if (j < 0 || j >= xs.length) return xs
  const out = [...xs]
  ;[out[i], out[j]] = [out[j]!, out[i]!]
  return out
}

// /statusline: a row per field, the shown ones first in their order, each with the open chat's sample; space shows or
// hides one, shift+↑↓ moves a shown one, r resets to the default. set writes the prefs and the line at once.
export function statusLineItems(
  { on, sample }: { on: StatusField[]; sample: (f: StatusField) => string },
  { set }: { set: (fields: StatusField[]) => unknown },
): Item[] {
  const rows = [...on, ...STATUS_FIELDS.filter((f) => !on.includes(f))]
  const reset = () => set(STATUS_DEFAULT)
  return rows.map((f): Item => {
    const shown = on.includes(f),
      flip = () => set(shown ? on.filter((x) => x !== f) : [...on, f])
    return {
      id: f,
      left: `${shown ? '[x]' : '[ ]'} ${t(`statusline.f.${f}`)}`,
      right: sample(f),
      ...(!shown && { fg: C.dim }),
      keep: true,
      run: flip,
      keys: { space: flip, r: reset },
      ...(shown && { shift: (d: -1 | 1) => set(moved(on, on.indexOf(f), d)) }),
    }
  })
}

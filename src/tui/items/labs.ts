import type { Lab } from '../../client/prefs.ts'
import { LABS, writeLinks } from '../../client/prefs.ts'
import { t } from '../../i18n/index.ts'
import { C } from '../views.tsx'
import { type SetPop, type Item } from './pop.ts'

// /labs: a row per lab; enter turns it on or off in the prefs file the app shares.
export function labsItems({ on }: { on: Lab[] }, { setPop }: { setPop: SetPop }): Item[] {
  return [
    { left: t('labs.note'), right: '', fg: C.dim, keep: true },
    ...LABS.map((id): Item => ({
      left: t(`labs.${id}`),
      right: t(on.includes(id) ? 'tui.on' : 'tui.off'),
      keep: true,
      run: () => (
        writeLinks({ labs: on.includes(id) ? on.filter((x) => x !== id) : [...on, id] }),
        setPop((m) => m && { ...m })
      ),
    })),
  ]
}

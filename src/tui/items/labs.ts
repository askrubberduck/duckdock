import { LABS_LISTED, toggled, type Lab } from '../../client/labs.ts'
import { t } from '../../i18n/index.ts'
import { saveLinks } from '../prefs-feed.ts'
import { C } from '../views.tsx'
import { type SetPop, type Item } from './pop.ts'

// /labs: a row per lab; enter turns it on or off in the prefs file the app shares.
export function labsItems({ on }: { on: Lab[] }, { setPop }: { setPop: SetPop }): Item[] {
  return [
    { left: t('labs.note'), right: '', fg: C.dim, keep: true },
    ...LABS_LISTED.map((id): Item => ({
      left: t(`labs.${id}`),
      right: t(on.includes(id) ? 'tui.on' : 'tui.off'),
      keep: true,
      run: () => (saveLinks({ labs: toggled(on, id) }), setPop((m) => m && { ...m })),
    })),
  ]
}

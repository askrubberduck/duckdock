import { isSharedLab } from '../../client/labs.ts'
import type { Lab } from '../../client/prefs.ts'
import { LABS } from '../../client/prefs.ts'
import { t } from '../../i18n/index.ts'
import { saveLinks } from '../prefs-feed.ts'
import { C } from '../views.tsx'
import { type SetPop, type Item } from './pop.ts'

// /labs: a row per lab; enter turns it on or off in the prefs file the app shares.
export function labsItems({ on, copy }: { on: Lab[]; copy: boolean }, { setPop }: { setPop: SetPop }): Item[] {
  return [
    { left: t('labs.note'), right: '', fg: C.dim, keep: true },
    ...(copy ? [{ left: t('settings.dockCopy'), right: '', fg: C.warn, keep: true }] : []),
    ...LABS.map((id): Item => ({
      left: t(`labs.${id}`),
      right: t(on.includes(id) ? 'tui.on' : 'tui.off'),
      keep: true,
      run:
        copy && isSharedLab(id)
          ? undefined
          : () => (
              saveLinks({ labs: on.includes(id) ? on.filter((x) => x !== id) : [...on, id] }),
              setPop((m) => m && { ...m })
            ),
    })),
    // a beta with no switch: it is on
    {
      lines: [[[`${t('labs.folders')} · ${t('settings.beta')}`, C.text]], [[`  ${t('folders.hint')} /groups`, C.dim]]],
      left: t('labs.folders'),
      right: '',
      keep: true,
    },
  ]
}

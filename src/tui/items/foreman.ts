import {
  factName,
  failWords,
  fixedName,
  fixedWord,
  type ForemanTab,
  type Key,
  keySet,
  levelWord,
  limitOf,
  limitWord,
  pastWords,
} from '../../client/factory/foreman-settings.ts'
import { flip } from '../../client/kits/look.ts'
import { t } from '../../i18n/index.ts'
import { levelsOf, type Result } from '../../protocol.ts'
import { C } from '../views.tsx'
import { note, type Item, type Run, type SetPop } from './pop.ts'

// The app's Factory tab in the project popup, over this copy's own settings: enter steps a level through its values, then
// as the layers under it; a limit is typed. A row with nothing to change is dim.
export function foremanItems(
  tab: ForemanTab,
  past: Result<'factory.foreman_past'> | null | undefined,
  { write, run, setPop }: { write: (patch: object) => Promise<unknown>; run: Run; setPop: SetPop },
): Item[] {
  const right = (word: string, k: Pick<Key<unknown>, 'from'>) => `${word} · ${t(`factorySettings.from.${k.from}`)}`
  const still = (left: string, word: string): Item => ({ left, right: word, fg: C.dim, keep: true })
  return [
    ...(tab.on ? [] : [note(t('foreman.lineOff'))]),
    ...(tab.noModel ? [note(t('foreman.noModel'))] : []),
    ...tab.levels.map((k): Item => {
      const all = levelsOf(k.kind),
        went = pastWords(k.kind, k.value, past?.kinds[k.kind], true),
        next = all[k.own === undefined ? 0 : all.indexOf(k.own) + 1] ?? null
      return {
        left: t(`foreman.kind.${k.kind}`),
        right: [right(levelWord(tab, k.value), k), went.rests ?? went.text].filter(Boolean).join(' · '),
        ...(k.byFile ? { fg: C.dim } : { run: () => run(write(keySet(k, next))) }),
        keep: true,
      }
    }),
    note(t('foreman.yours')),
    ...tab.fixed.filter((x) => !x.line).map((x) => still(fixedName(x), fixedWord(x))),
    ...(tab.scripts.names.length ? [note(t('foreman.scripts'))] : []),
    ...tab.scripts.names.map((x): Item => ({
      left: x,
      right: right(t(tab.scripts.value.includes(x) ? 'tui.on' : 'tui.off'), tab.scripts),
      ...(tab.scripts.byFile
        ? { fg: C.dim }
        : { run: () => run(write(keySet(tab.scripts, flip(tab.scripts.value, x)))) }),
      keep: true,
    })),
    ...(past?.fails.length ? [note(failWords(past.fails)!)] : []),
    ...tab.limits.map((k): Item => ({
      left: t(`foreman.limit.${k.id}`),
      right: right(limitWord(k.value), k),
      ...(k.byFile
        ? { fg: C.dim }
        : {
            run: () =>
              setPop({
                k: 'rename',
                text: `${t(k.id === 'weekUsd' ? 'foreman.limit.weekAsk' : 'foreman.limit.maxUsd')}: `,
                q: k.own === undefined ? '' : k.own === false ? '-' : String(k.own),
                save: async (v) => run(write(keySet(k, k.id === 'weekUsd' && v.trim() === '-' ? false : limitOf(v)))),
              }),
          }),
      keep: true,
    })),
    ...tab.fixed.flatMap((x) => (x.from ? [still(fixedName(x), right(fixedWord(x), { from: x.from }))] : [])),
    ...tab.facts.map((x) => still(factName(x.id), right(x.value, x))),
  ]
}

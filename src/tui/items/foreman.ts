import {
  aloneWords,
  factName,
  failWords,
  fixedName,
  fixedWord,
  type ForemanTab,
  globsOf,
  globsWord,
  type Key,
  keySet,
  levelWord,
  limitOf,
  limitWord,
  mergeNote,
  mergeWord,
  pastWords,
} from '../../client/factory/foreman-settings.ts'
import { flip } from '../../client/kits/look.ts'
import { t } from '../../i18n/index.ts'
import { levelsOf, MERGES_ALONE, type Result } from '../../protocol.ts'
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
  // A value that is typed. ask: its question; q: what it is now.
  const typed = <T>(
    k: Key<T>,
    left: string,
    word: string,
    ask: string,
    q: string,
    of: (v: string) => unknown,
  ): Item => ({
    ...{ left, right: right(word, k), keep: true },
    ...(k.byFile
      ? { fg: C.dim }
      : {
          run: () =>
            setPop({
              ...{ k: 'rename', text: `${ask}: `, q },
              save: async (v) => run(write(keySet<unknown>(k, of(v)))),
            }),
        }),
  })
  const { alone, sizes, protected: globs } = tab.merge,
    nextAlone = MERGES_ALONE[alone.own === undefined ? 0 : MERGES_ALONE.indexOf(alone.own) + 1] ?? null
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
    note(t('merge.title')),
    ...(mergeNote(tab) ? [note(mergeNote(tab))] : []),
    {
      ...{ left: t('merge.alone'), right: right(mergeWord(alone.value), alone), keep: true },
      ...(alone.byFile ? { fg: C.dim } : { run: () => run(write(keySet(alone, nextAlone))) }),
    },
    ...sizes.map((k) => {
      const { rests, text } = aloneWords(past?.alone[k.id]),
        own = k.own === undefined ? '' : String(k.own),
        word = [String(k.value), rests ?? text].filter(Boolean).join(' · ')
      return typed(k, t(`merge.size.${k.id}`), word, t('merge.linesAsk'), own, limitOf)
    }),
    still(t('merge.big'), t('foreman.level.human')),
    typed(
      globs,
      t('merge.protected'),
      globsWord(globs.value),
      t('merge.protected'),
      globs.own?.join(', ') ?? '',
      globsOf,
    ),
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
    ...tab.limits.map((k) =>
      typed(
        k,
        t(`foreman.limit.${k.id}`),
        limitWord(k.value),
        t(k.id === 'weekUsd' ? 'foreman.limit.weekAsk' : 'foreman.limit.maxUsd'),
        k.own === undefined ? '' : k.own === false ? '-' : String(k.own),
        (v) => (k.id === 'weekUsd' && v.trim() === '-' ? false : limitOf(v)),
      ),
    ),
    ...tab.fixed.flatMap((x) => (x.from ? [still(fixedName(x), right(fixedWord(x), { from: x.from }))] : [])),
    ...tab.facts.map((x) => still(factName(x.id), right(x.value, x))),
  ]
}

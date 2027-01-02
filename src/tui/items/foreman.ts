import {
  aloneWords,
  factName,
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
} from '../../client/factory/foreman-settings.ts'
import { layerWord } from '../../client/factory/keys.ts'
import { t } from '../../i18n/index.ts'
import { MERGES_ALONE, type Result } from '../../protocol.ts'
import { C } from '../views.tsx'
import { note, type Item, type Run, type SetPop } from './pop.ts'

// The app's Factory tab in the project popup, over this copy's own settings: enter steps a choice through its values, then
// as the layers under it; a limit is typed. A row with nothing to change is dim.
export function foremanItems(
  tab: ForemanTab,
  past: Result<'factory.foreman_past'> | null | undefined,
  { copy, write, run, setPop }: { copy: string; write: (patch: object) => Promise<unknown>; run: Run; setPop: SetPop },
): Item[] {
  const right = (word: string, k: Pick<Key<unknown>, 'from'>) => `${word} · ${layerWord(k.from, copy)}`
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
  const { alone, sizes, protected: globs, minutes } = tab.merge,
    nextAlone = MERGES_ALONE[alone.own === undefined ? 0 : MERGES_ALONE.indexOf(alone.own) + 1] ?? null
  return [
    ...(tab.on ? [] : [note(t('foreman.lineOff'))]),
    ...(tab.noModel ? [note(t('foreman.noModel'))] : []),
    note(t('merge.title')),
    ...(mergeNote(tab) ? [note(mergeNote(tab))] : []),
    {
      ...{ left: t('merge.alone'), right: right(mergeWord(alone.value), alone), keep: true },
      ...(alone.byFile ? { fg: C.dim } : { run: () => run(write(keySet(alone, nextAlone))) }),
    },
    ...sizes.map((k) => {
      const own = k.own === undefined ? '' : String(k.own),
        { text, over } = aloneWords(past?.alone[k.id]),
        word = [String(k.value), over ?? text].filter(Boolean).join(' · ')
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
    ...(minutes
      ? [
          typed(
            minutes,
            t('merge.minutes'),
            String(minutes.value),
            t('merge.minutes'),
            minutes.own === undefined ? '' : String(minutes.own),
            limitOf,
          ),
        ]
      : []),
    note(t('foreman.yours')),
    ...tab.fixed.filter((x) => !x.line).map((x) => still(fixedName(x), fixedWord(x))),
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

import { kitHostLook, type KitHostLook } from '../../client/kit-look.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { HostKit, KitConflict, Result } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Cell, Item, Run, SetPop } from './pop.ts'

export type KitsModel = {
  lib: Result<'kit.list'> | undefined
  have: Record<string, HostKit[]>
  hosts: HostState[]
}
export type KitsActions = {
  assign: (name: string, hosts: 'all' | string[] | null) => Promise<unknown>
  remove: (name: string) => Promise<unknown>
  resolve: (host: string, name: string, c: KitConflict, take: 'take' | 'keep') => Promise<unknown>
  importFile: (path: string) => Promise<unknown>
  clock: () => number
  run: Run
  setPop: SetPop
}

const word = (l: KitHostLook) =>
  l.k === 'conflicts' || l.k === 'secrets' ? t(`kits.state.${l.k}`, { n: l.n }) : t(`kits.state.${l.k}`)
const fg = (l: KitHostLook) =>
  l.k === 'ok' ? C.ok : l.k === 'conflicts' || l.k === 'approve' ? C.warn : l.k === 'secrets' ? C.err : C.dim

// /kits: a row per library kit, its hosts' states under it. space: all hosts or none; h: the chosen hosts (a list);
// r: its conflicts, by number, then t (the kit's) or k (the host's); d: remove the kit (y); i on any row: import a
// .ddkit by its path here.
export function kitsItems({ lib, have, hosts }: KitsModel, a: KitsActions): Item[] {
  const importKit = () =>
    a.setPop((m) => ({
      k: 'rename',
      text: t('tui.kits.importPrompt'),
      q: '',
      up: m ?? undefined,
      save: (v) => a.importFile(v.trim()),
    }))
  const keys = { i: importKit }
  if (!lib) return [{ left: t('tui.kits.loading'), right: '', fg: C.dim, keep: true, keys }]
  const row = (k: Result<'kit.list'>['kits'][number]): Item => {
    const per = hosts.map((h) => {
      const mine = have[h.name]?.find((x) => x.name === k.name)
      return { h, mine, l: kitHostLook(k, h, mine) }
    })
    const conflicts = per.flatMap((x) => (x.mine?.conflicts ?? []).map((c) => ({ host: x.h.name, c })))
    const lines: Cell[][] = [
      [
        [k.name, C.text],
        [`  ${k.missing ? t('kits.fileGone') : k.version.slice(0, 4)}`, k.missing ? C.err : C.dim],
        [`  ${k.hosts === null ? t('kits.hostsNone') : k.hosts === 'all' ? t('kits.all') : k.hosts.join(', ')}`, C.dim],
        ...(k.description ? [[`  ${k.description}`, C.dim] as Cell] : []),
      ],
      ...(per.some((x) => x.l.k !== 'none')
        ? [
            per
              .filter((x) => x.l.k !== 'none')
              .flatMap((x): Cell[] => [
                [`  ${x.h.name} `, C.dim],
                [word(x.l), fg(x.l)],
              ]),
          ]
        : []),
      ...(k.exec ? [[[`  ${t('kits.approveLater')}`, C.warn] as Cell]] : []),
    ]
    const pickConflict = () =>
      conflicts.length
      && a.setPop((m) => ({
        k: 'choose',
        at: a.clock(),
        text: conflicts
          .slice(0, 9)
          .map((x, i) => `${i + 1} ${x.host} ${x.c.path}: ${t(`kits.why.${x.c.reason}`, { kit: x.c.other ?? '' })}`)
          .join('\n'),
        hint: t('tui.moveKeys'),
        up: m ?? undefined,
        opts: Object.fromEntries(
          conflicts.slice(0, 9).map((x, i) => [
            String(i + 1),
            () =>
              a.setPop({
                k: 'choose',
                at: a.clock(),
                text: `${x.host} ${x.c.path}`,
                hint: t('tui.kits.resolveKeys'),
                up: m ?? undefined,
                opts: {
                  t: () => void a.run(a.resolve(x.host, k.name, x.c, 'take')),
                  k: () => void a.run(a.resolve(x.host, k.name, x.c, 'keep')),
                },
              }),
          ]),
        ),
      }))
    return {
      lines,
      left: k.name,
      right: '',
      keep: true,
      keys: {
        ...keys,
        space: () => void a.run(a.assign(k.name, k.hosts === null ? 'all' : null)),
        h: () =>
          a.setPop((m) => ({
            k: 'rename',
            text: t('tui.kits.hostsPrompt'),
            q: Array.isArray(k.hosts) ? k.hosts.join(', ') : '',
            up: m ?? undefined,
            save: (v) =>
              a.assign(
                k.name,
                v
                  .split(',')
                  .map((x) => x.trim())
                  .filter(Boolean),
              ),
          })),
        r: pickConflict,
        d: () =>
          a.setPop((m) => ({
            k: 'choose',
            at: a.clock(),
            text: t('kits.removeAsk', { name: k.name }),
            up: m ?? undefined,
            opts: { y: () => void a.run(a.remove(k.name)) },
          })),
      },
    }
  }
  return [
    { left: `${t('kits.sourceLocal')} · ${lib.dir}`, right: '', fg: C.dim, keep: true, keys },
    ...(lib.kits.length ? lib.kits.map(row) : [{ left: t('kits.none'), right: '', fg: C.dim, keep: true, keys }]),
  ]
}

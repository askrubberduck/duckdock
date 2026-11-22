import { vaultLook, vaultWord } from '../../client/kit-look.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Result, VaultEntry, VaultHostState } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Cell, Item, Run, SetPop } from './pop.ts'

export type VaultModel = {
  source: string
  v: Result<'vault.list'> | undefined
  st: Record<string, VaultHostState>
  hosts: HostState[]
}
export type VaultActions = {
  addSecret: (line: string) => Promise<unknown>
  addFile: (line: string) => Promise<unknown>
  assign: (e: VaultEntry, hosts: 'all' | null) => Promise<unknown>
  remove: (e: VaultEntry) => Promise<unknown>
  take: (e: VaultEntry, host: string) => Promise<unknown>
  keep: (e: VaultEntry, host: string) => Promise<unknown>
  clock: () => number
  run: Run
  setPop: SetPop
}

// /vault: a row per entry, its hosts' states under it. space: all hosts or none; r: a host's own in the way, by
// number, then t (the vault's) or k (the host's); d: delete (y); s and f on any row: add a secret (NAME=value) or a
// file (~/path < /local/file).
export function vaultItems({ source, v, st, hosts }: VaultModel, a: VaultActions): Item[] {
  const prompt = (text: string, save: (x: string) => Promise<unknown>) =>
    a.setPop((m) => ({ k: 'rename', text, q: '', up: m ?? undefined, save }))
  const keys = {
    s: () => prompt(t('tui.vault.secretPrompt'), a.addSecret),
    f: () => prompt(t('tui.vault.filePrompt'), a.addFile),
  }
  const head: Item = {
    left: `${source === 'local' ? t('kits.sourceLocal') : t('kits.sourceHub', { host: source })} · ${t('vault.plain', { host: source })}`,
    right: '',
    fg: C.warn,
    keep: true,
    keys,
  }
  if (!v) return [head]
  const row = (e: VaultEntry): Item => {
    const per = hosts.map((h) => ({ h, l: vaultLook(e, h, st[h.name]) }))
    const own = per.filter((x) => x.l.k === 'conflict')
    const lines: Cell[][] = [
      [
        [e.name, C.text],
        [
          `  ${e.kind === 'secret' ? t('vault.secret') : t('vault.file', { mode: (e.mode ?? 0o600).toString(8).padStart(4, '0') })}`,
          C.dim,
        ],
        [`  ${e.hosts === null ? t('kits.hostsNone') : t('kits.all')}`, C.dim],
      ],
      ...(per.some((x) => x.l.k !== 'none')
        ? [
            per
              .filter((x) => x.l.k !== 'none')
              .flatMap((x): Cell[] => [
                [`  ${x.h.name} `, C.dim],
                [vaultWord(x.l), x.l.k === 'ok' ? C.ok : x.l.k === 'conflict' || x.l.k === 'edited' ? C.warn : C.dim],
              ]),
          ]
        : []),
    ]
    return {
      lines,
      left: e.name,
      right: '',
      keep: true,
      keys: {
        ...keys,
        space: () => void a.run(a.assign(e, e.hosts === null ? 'all' : null)),
        r: () =>
          own.length
          && a.setPop((m) => ({
            k: 'choose',
            at: a.clock(),
            text: own
              .slice(0, 9)
              .map((x, i) => `${i + 1} ${t('vault.own', { host: x.h.name, name: e.name })}`)
              .join('\n'),
            up: m ?? undefined,
            opts: Object.fromEntries(
              own.slice(0, 9).map((x, i) => [
                String(i + 1),
                () =>
                  a.setPop({
                    k: 'choose',
                    at: a.clock(),
                    text: t('vault.own', { host: x.h.name, name: e.name }),
                    hint: t('tui.vault.resolveKeys'),
                    up: m ?? undefined,
                    opts: {
                      t: () => void a.run(a.take(e, x.h.name)),
                      k: () => void a.run(a.keep(e, x.h.name)),
                    },
                  }),
              ]),
            ),
          })),
        d: () =>
          a.setPop((m) => ({
            k: 'choose',
            at: a.clock(),
            text: t('vault.deleteAsk', { name: e.name }),
            up: m ?? undefined,
            opts: { y: () => void a.run(a.remove(e)) },
          })),
      },
    }
  }
  return [
    head,
    ...(v.entries.length ? v.entries.map(row) : [{ left: t('vault.none'), right: '', fg: C.dim, keep: true, keys }]),
  ]
}

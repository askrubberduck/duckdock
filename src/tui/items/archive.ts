import { archiveEvery, archiveStale, archivedHost, archiveSize } from '../../client/archive-rule.ts'
import type { ArchiveStatus } from '../../client/archive-run.ts'
import { ago } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { ArchiveSettings } from '../../settings-schema.ts'
import { C } from '../views.tsx'
import type { Cell, Item, Run, SetPop } from './pop.ts'

export type ArchiveModel = {
  s: ArchiveSettings | undefined
  hosts: { name: string; connected: boolean }[]
  status: Record<string, ArchiveStatus>
  now: number
}
export type ArchiveActions = {
  now: (host: string) => unknown // the runner's now
  dock: (patch: unknown) => Promise<unknown> // into dock.json, then the hosts; refused off the schema
  run: Run
  setPop: SetPop
}

// /archive: the archive's off line (enter turns it on), a row per host (enter runs it now, space its own on, p its
// paths) and the secrets note; o turns the archive on or off from any row.
export function archiveItems(
  { s, hosts, status, now }: ArchiveModel,
  { now: runNow, dock, run, setPop }: ArchiveActions,
): Item[] {
  const toggle = () => run(dock({ archive: { on: !s?.on } }))
  const keys = { o: toggle }
  const host = ({ name, connected }: ArchiveModel['hosts'][number]): Item => {
    const st = status[name],
      on = archivedHost(s, name),
      paths = s?.hosts?.[name]?.paths ?? []
    const last = st?.running ? t('archive.running') : st?.at ? ago(now - st.at) : t('archive.never')
    const lines: Cell[][] = [
      [
        [name, C.text],
        [`  ${t(on ? 'tui.on' : 'tui.off')}`, on ? C.ok : C.dim],
        [`  ${t('archive.last')}: ${last}`, C.dim],
        ...(st?.size !== undefined ? [[`  ${archiveSize(st.size)}`, C.dim] as Cell] : []),
      ],
      ...(st?.error ? [[[`  ${st.error}`, C.err] as Cell]] : []),
      ...(connected && on && !st?.running && archiveStale(s, st, now)
        ? [[[`  ${t('archive.stale', { n: 3 * archiveEvery(s) })}`, C.warn] as Cell]]
        : []),
      [[`  ${t('archive.paths')}: ${paths.join(', ') || '—'}`, C.dim]],
    ]
    return {
      lines,
      left: name,
      right: '',
      keep: true,
      run: () => runNow(name),
      keys: {
        ...keys,
        space: () => run(dock({ archive: { hosts: { [name]: { on: !(s?.hosts?.[name]?.on ?? name !== 'local') } } } })),
        p: () =>
          setPop((m) => ({
            k: 'rename',
            text: t('tui.archive.pathPrompt'),
            q: paths.join(', '),
            up: m ?? undefined,
            save: (v) =>
              dock({
                archive: {
                  hosts: {
                    [name]: {
                      paths: v
                        .split(',')
                        .map((x) => x.trim())
                        .filter(Boolean),
                    },
                  },
                },
              }),
          })),
      },
    }
  }
  return [
    ...(s?.on ? [] : [{ left: t('tui.archive.off'), right: '', keep: true, run: toggle, keys }]),
    ...hosts.map(host),
    { left: t('archive.secrets'), right: '', fg: C.dim, keep: true, keys },
  ]
}

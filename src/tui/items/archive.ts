import { restoreTargets } from '../../client/archive-pick.ts'
import { archiveSize } from '../../client/archive-rule.ts'
import { archiveLook } from '../../client/look.ts'
import { hubOf } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { CHECKPOINT_EVERY, type ArchiveStatus, type HostSettings } from '../../protocol.ts'
import type { ArchiveSettings } from '../../settings-schema.ts'
import { C } from '../views.tsx'
import type { Cell, Item, Run, SetPop } from './pop.ts'

export type ArchiveModel = {
  s: ArchiveSettings | undefined
  hosts: Pick<HostState, 'name' | 'connected' | 'hub' | 'home' | 'sessions' | 'projects' | 'trees'>[]
  status: Record<string, ArchiveStatus>
  hub: string | undefined // the dock's hub (dockHub)
  onHub: { hosts: Record<string, ArchiveStatus>; root: string } | undefined // its archive.status, with to "hub"
  root: string // this machine's folder (archiveRoot), with to "mac"
  now: number
  restoring: string | undefined // the host a restore of is under way
  checkpoints: Record<string, HostSettings['checkpoints']> // each connected host's, from its host settings
}
export type ArchiveActions = {
  now: (host: string) => Promise<unknown> // the runner's now
  hubNow: (host: string) => Promise<unknown> // the hub's archive.now of its member
  dock: (patch: unknown) => Promise<unknown> // into dock.json, then the hosts; refused off the schema
  restore: (from: string, to: string) => Promise<unknown> // from's archive onto to, then from's pins to to and from gone
  checkpoints: (host: string, on: boolean) => Promise<unknown> // that host's checkpoints to origin on or off
  every: (host: string, every: number | null) => Promise<unknown> // their interval in minutes (null: the default)
  clock: () => number // the time a confirm opens
  run: Run
  setPop: SetPop
}

// /archive: the archive's off line (enter turns it on), a row per host (enter runs it now, x its own on or off, p its
// paths, r restores it to another host: picked by number, then y; c a connected host's checkpoints to origin, i their
// interval), where it
// lies (enter switches this machine and the hub) and the secrets note; o turns the archive on or off from any row, k sets
// the days after which the hosts are cleaned. With
// to "hub", a member of the hub reads its status from the hub, and its now is the hub's.
export function archiveItems(
  { s, hosts, status, hub, onHub, root, now, restoring, checkpoints }: ArchiveModel,
  { now: runNow, hubNow, dock, restore, checkpoints: setCheckpoints, every, clock, run, setPop }: ArchiveActions,
): Item[] {
  const toggle = () => run(dock({ archive: { on: !s?.on } }))
  // k: the days after which a host's archived transcripts go (empty: never), from any row
  const clean = () =>
    setPop((m) => ({
      k: 'rename',
      text: t('tui.archive.cleanPrompt'),
      q: s?.clean ? String(s.clean) : '',
      up: m ?? undefined,
      save: (v) => dock({ archive: { clean: v.trim() ? Number(v.trim()) : null } }),
    }))
  const keys = { o: toggle, k: clean }
  const toHub = s?.to === 'hub'
  const where: Item = {
    lines: [
      [
        [`${t('archive.to')}: `, C.dim],
        [toHub ? t('archive.toHub', { host: hub ?? '—' }) : t('archive.toMac'), C.text],
        ...(hub || toHub ? [] : [[`  ${t('archive.toHubNone')}`, C.dim] as Cell]),
      ],
      [[`  ${t('archive.dir')}: ${toHub ? (onHub?.root ?? '…') : root}`, C.dim]],
      [[`  ${t('archive.hubHint')}`, C.dim]],
      [[`  ${s?.clean ? t('archive.cleanDays', { n: s.clean }) : t('archive.cleanNote')}  (k)`, C.dim]],
    ],
    left: t('archive.to'),
    right: '',
    keep: true,
    run: () => (toHub || hub) && run(dock({ archive: { to: toHub ? 'mac' : 'hub' } })),
    keys,
  }
  const host = ({ name, connected, trees }: ArchiveModel['hosts'][number]): Item => {
    const viaHub = toHub && !!hub && hubOf(name, hosts) === hub
    const st = viaHub ? onHub?.hosts[name] : status[name],
      paths = s?.hosts?.[name]?.paths ?? [],
      cp = checkpoints[name]
    const look = archiveLook(s, name, st, { connected, read: !viaHub || !!onHub, restoring: restoring === name }, now)
    const targets = restoreTargets(hosts, name, st?.home),
      ok = targets.filter((x) => x.ok).slice(0, 9) // picked by 1-9
    const lines: Cell[][] = [
      [
        [name, C.text],
        [`  ${look.word}`, trees && look.role !== 'err' ? C.warn : C[look.role]],
        ...(viaHub ? [[`  ${t('archive.onHub')}`, C.dim] as Cell] : []),
        ...(st?.size !== undefined ? [[`  ${archiveSize(st.size)}`, C.dim] as Cell] : []),
        ...(st?.cleaned?.bytes
          ? [[`  ${t('archive.cleaned', { size: archiveSize(st.cleaned.bytes) })}`, C.dim] as Cell]
          : []),
      ],
      ...(st?.error ? [[[`  ${st.error}`, C.err] as Cell]] : []),
      ...(trees ? [[[`  ${t('archive.trees')}`, C.warn] as Cell]] : []),
      [[`  ${t('archive.paths')}: ${paths.join(', ') || '—'}`, C.dim]],
      // Shown once read from the host: unread is no "off".
      ...(connected && cp
        ? [
            [
              [
                `  ${t('tui.archive.checkpoints', { on: t(cp.on ? 'tui.on' : 'tui.off') })}`,
                cp.on ? C.ok : C.dim,
              ] as Cell,
              [`  ${t('archive.checkpointsHint', { n: cp.every ?? CHECKPOINT_EVERY })}`, C.dim] as Cell,
            ],
          ]
        : []),
    ]
    return {
      lines,
      left: name,
      right: '',
      keep: true,
      run: () => run(viaHub ? hubNow(name) : runNow(name)),
      keys: {
        ...keys,
        r: () =>
          st?.at
          && !st.running
          && !restoring
          && setPop((m) => ({
            k: 'choose',
            at: clock(),
            text: [
              `${t('archive.restoreTo', { from: name })}: ${ok.map((x, i) => `${i + 1} ${x.name}`).join('  ') || '—'}`,
              ...targets.filter((x) => !x.ok).map((x) => x.why),
            ].join('\n'),
            hint: t('tui.moveKeys'),
            up: m ?? undefined,
            opts: Object.fromEntries(
              ok.map((x, i) => [
                String(i + 1),
                () =>
                  setPop({
                    k: 'choose',
                    at: clock(),
                    title: t('archive.restoreGo'),
                    text: x.ask,
                    up: m ?? undefined,
                    opts: { y: () => void run(restore(name, x.name)) },
                  }),
              ]),
            ),
          })),
        c: () => connected && !!cp && run(setCheckpoints(name, !cp.on)),
        i: () =>
          connected
          && !!cp
          && setPop((m) => ({
            k: 'rename',
            text: t('tui.archive.everyPrompt'),
            q: cp.every === undefined ? '' : String(cp.every),
            up: m ?? undefined,
            save: (v) => every(name, v.trim() ? Number(v.trim()) : null),
          })),
        x: () => run(dock({ archive: { hosts: { [name]: { on: !(s?.hosts?.[name]?.on ?? true) } } } })),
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
    where,
    { left: t('archive.secrets'), right: '', fg: C.dim, keep: true, keys },
  ]
}

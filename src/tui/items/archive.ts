import { restoreTargets } from '../../client/archive/pick.ts'
import { ownOr } from '../../client/archive/rule.ts'
import { bytes } from '../../client/format.ts'
import { archiveLook, cpWord, daysWord } from '../../client/look.ts'
import { hubOf } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import {
  CHECKPOINT_EVERY,
  RETENTION_DAYS,
  type ArchiveStatus,
  type DockSettings,
  type HostSettings,
} from '../../protocol.ts'
import type { ArchiveSettings } from '../../schema/settings.ts'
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
  app: Pick<DockSettings, 'retentionDays' | 'archivedDays' | 'checkpoints'> | undefined // every host's (dock.json)
  own: Record<string, HostSettings> // each connected host's own settings, once read
}
export type ArchiveActions = {
  now: (host: string) => Promise<unknown> // the runner's now
  hubNow: (host: string) => Promise<unknown> // the hub's archive.now of its member
  dock: (patch: unknown) => Promise<unknown> // into dock.json, then the hosts; refused off the schema
  restore: (from: string, to: string) => Promise<unknown> // from's archive onto to, then from's pins to to and from gone
  setHost: (host: string, patch: Partial<Record<keyof HostSettings, unknown>>) => Promise<unknown> // null: as on all
  clock: () => number // the time a confirm opens
  run: Run
  setPop: SetPop
}

// Days typed into a prompt: empty, none (null: as on all hosts, or the default); "never" or its word, off; else a number.
const daysOf = (v: string) => {
  const x = v.trim().toLowerCase()
  return !x ? null : x === 'never' || x === t('archive.neverBox') ? 'off' : Number(x)
}

// /archive: the archive's off line (enter turns it on), a row per host (enter runs it now, x its own on or off, p its
// paths, r restores it to another host: picked by number, then y; c, i its own checkpoints on or off and interval, d
// its own days for agent session files, H for chat history, u all three as on all hosts), where it lies (enter switches
// this machine and the hub; c, i every host's checkpoints) and the secrets note. From any row: o turns the archive on
// or off, k sets every host's days for agent session files, h for chat history, a for archived workspaces. With to
// "hub", a member of the hub reads its status from the hub, and its now is the hub's.
export function archiveItems(
  { s, hosts, status, hub, onHub, root, now, restoring, app, own }: ArchiveModel,
  { now: runNow, hubNow, dock, restore, setHost, clock, run, setPop }: ArchiveActions,
): Item[] {
  const toggle = () => run(dock({ archive: { on: !s?.on } }))
  const ask = (text: string, q: string, save: (v: string) => Promise<unknown>) =>
    setPop((m) => ({ k: 'rename', text, q, up: m ?? undefined, save }))
  const days = (v: number | 'off' | undefined) =>
    v === undefined ? '' : v === 'off' ? t('archive.neverBox') : String(v)
  const keep = app?.retentionDays ?? RETENTION_DAYS
  const orNone = (v: string) => {
    const d = daysOf(v)
    return d === 'off' ? null : d
  }
  const keys = {
    o: toggle,
    k: () => ask(t('tui.archive.cleanPrompt'), days(s?.clean), (v) => dock({ archive: { clean: orNone(v) } })),
    a: () => ask(t('tui.archive.workspacesPrompt'), days(app?.archivedDays), (v) => dock({ archivedDays: orNone(v) })),
    h: () => ask(t('tui.archive.historyPrompt'), days(keep), (v) => dock({ retentionDays: daysOf(v) })),
  }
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
      [
        [
          `  ${t('archive.keepAll')}: ${[
            `${t('archive.chipClean', { v: daysWord(s?.clean) })} (k)`,
            `${t('archive.chipHistory', { v: daysWord(keep) })} (h)`,
            `${t('archive.chipWorkspaces', { v: daysWord(app?.archivedDays) })} (a)`,
            `${t('archive.chipCp', { v: cpWord(app?.checkpoints) })} (c, i)`,
          ].join(' · ')}`,
          C.dim,
        ],
      ],
    ],
    left: t('archive.to'),
    right: '',
    keep: true,
    run: () => (toHub || hub) && run(dock({ archive: { to: toHub ? 'mac' : 'hub' } })),
    keys: {
      ...keys,
      c: () => run(dock({ checkpoints: { on: !app?.checkpoints?.on } })),
      i: () =>
        ask(
          t('tui.archive.everyPrompt'),
          app?.checkpoints?.every === undefined ? '' : String(app.checkpoints.every),
          (v) => dock({ checkpoints: { every: v.trim() ? Number(v.trim()) : null } }),
        ),
    },
  }
  const host = ({ name, connected, trees }: ArchiveModel['hosts'][number]): Item => {
    const viaHub = toHub && !!hub && hubOf(name, hosts) === hub
    const st = viaHub ? onHub?.hosts[name] : status[name],
      paths = s?.hosts?.[name]?.paths ?? [],
      clean = s?.hosts?.[name]?.clean,
      read = connected && !!own[name] // its own settings shown once read: unread is no "as on all hosts"
    const hist = ownOr(own[name], app, 'retentionDays'),
      cp = ownOr(own[name], app, 'checkpoints')
    const mine = (on: boolean, x: string) => (on ? `${x} (${t('tui.archive.own')})` : x)
    const look = archiveLook(s, name, st, { connected, read: !viaHub || !!onHub, restoring: restoring === name }, now)
    const targets = restoreTargets(hosts, name, st?.home),
      ok = targets.filter((x) => x.ok).slice(0, 9) // picked by 1-9
    const lines: Cell[][] = [
      [
        [name, C.text],
        [`  ${look.word}`, trees && look.role !== 'err' ? C.warn : C[look.role]],
        ...(viaHub ? [[`  ${t('archive.onHub')}`, C.dim] as Cell] : []),
        ...(st?.size !== undefined ? [[`  ${bytes(st.size)}`, C.dim] as Cell] : []),
        ...(st?.cleaned?.bytes
          ? [[`  ${t('archive.cleaned', { size: bytes(st.cleaned.bytes) })}`, C.dim] as Cell]
          : []),
      ],
      ...(st?.error ? [[[`  ${st.error}`, C.err] as Cell]] : []),
      ...(trees ? [[[`  ${t('archive.trees')}`, C.warn] as Cell]] : []),
      [[`  ${t('archive.extra')}: ${paths.join(', ') || '—'}`, C.dim]],
      [
        [
          `  ${[
            mine(clean !== undefined, t('archive.chipClean', { v: daysWord(clean ?? s?.clean) })),
            ...(read
              ? [
                  mine(hist.own, t('archive.chipHistory', { v: daysWord(hist.value ?? RETENTION_DAYS) })),
                  mine(cp.own, t('archive.chipCp', { v: cpWord(cp.value) })),
                ]
              : []),
          ].join(' · ')}`,
          C.dim,
        ],
      ],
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
        // its own table whole: off is on: false, or every host's on would win
        c: () =>
          read
          && run(setHost(name, { checkpoints: { on: !cp.value?.on, every: cp.value?.every ?? CHECKPOINT_EVERY } })),
        i: () =>
          read
          && ask(t('tui.archive.ownEveryPrompt', { host: name }), cp.own ? String(cp.value?.every ?? '') : '', (v) =>
            setHost(name, {
              checkpoints: v.trim() ? { on: !!cp.value?.on, every: Number(v.trim()) } : null,
            }),
          ),
        d: () =>
          ask(t('tui.archive.ownCleanPrompt', { host: name }), days(clean), (v) =>
            dock({ archive: { hosts: { [name]: { clean: daysOf(v) } } } }),
          ),
        H: () =>
          read
          && ask(t('tui.archive.ownHistoryPrompt', { host: name }), hist.own ? days(hist.value) : '', (v) =>
            setHost(name, { retentionDays: daysOf(v) }),
          ),
        u: () =>
          run(
            Promise.all([
              dock({ archive: { hosts: { [name]: { clean: null } } } }),
              ...(read ? [setHost(name, { retentionDays: null, checkpoints: null })] : []),
            ]),
          ),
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

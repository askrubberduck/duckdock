import {
  canDropCopy,
  envCan,
  envList,
  type EnvRow,
  type HostEnv,
  hostRowId,
  hostRows,
  hostSum,
  rowCan,
} from '../../client/env-list.ts'
import { groupName, groupsWord, vaultLook, vaultRole, vaultRow, vaultWord } from '../../client/kit-look.ts'
import { dateText } from '../../client/look.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { GroupId, HostGroups, Result, VaultEntry, VaultHostState } from '../../protocol.ts'
import { C } from '../views.tsx'
import { groupsPick } from './groups.ts'
import type { Cell, Item, Run, SetPop } from './pop.ts'

type VaultModel = {
  source: string
  v: Result<'vault.list'> | undefined
  err: string // the last vault.list failure, shown under Shared as the app shows it; '' when it loaded
  st: Record<string, VaultHostState>
  hosts: HostState[]
  groups: HostGroups | null // group.list of the kits' source: the shared variables are its groups' env
  group: Record<string, GroupId> // each host's (kit-reads.ts useHostGroups)
  copy: boolean // dock.json is a moved panel's copy (or does not parse): the shared list is read-only
  views: Record<string, HostEnv> // each connected host's own variables and the secrets it lacks
  secrets: Record<string, Result<'secret.list'>> // each connected host's
  lab: boolean // the "vault" lab: off, no file rows
}
type VaultActions = {
  setEnv: (host: string, key: string, value: string | null) => Promise<unknown> // null: removed
  setOwnSecret: (host: string, name: string, value: string | null) => Promise<unknown> // null: the shared one acts
  write: {
    setVar: (name: string, value: string | null, groups?: readonly GroupId[]) => Promise<unknown>
    allChats: (name: string, on: boolean, groups?: readonly GroupId[]) => Promise<unknown>
    setSecret: (name: string, value: string) => Promise<Pick<VaultEntry, 'groups'>>
    removeSecret: (r: EnvRow & { kind: 'secret' }, vars: boolean) => Promise<unknown>
    send: (name: string) => Promise<unknown>
    setGroups: (r: EnvRow, groups: GroupId[]) => Promise<unknown>
    dropCopy: (host: string, name: string) => Promise<unknown>
  }
  addFile: (line: string) => Promise<unknown>
  assign: (e: VaultEntry, groups: GroupId[]) => Promise<unknown>
  remove: (e: VaultEntry) => Promise<unknown>
  take: (e: VaultEntry, host: string) => Promise<unknown>
  keep: (e: VaultEntry, host: string) => Promise<unknown>
  clock: () => number
  run: Run
  setPop: SetPop
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

// /env, as the app's Environment: Shared (the groups' variables, the vault's secrets: a add NAME=value or a secret's
// NAME, e edit, d remove, g its groups, space into all chats, o own for a host, x delete a host's copy while the source does not
// answer), then each host's own values (over the shared ones first), then the vault's files, experimental. A secret's
// value is typed in hidden.
export function envItems(m: VaultModel, a: VaultActions): Item[] {
  const rows = envList({
    entries: m.v?.entries ?? [],
    groups: m.groups,
    group: m.group,
    hosts: m.hosts,
    st: m.st,
    views: m.views,
  })
  const can = envCan({ copy: m.copy, remote: false })
  const ask = (text: string, save: (x: string) => Promise<unknown>, hide = false, q = '') =>
    a.setPop((p) => ({ k: 'rename', text, q, up: p ?? undefined, save, ...(hide && { hide }) }))
  const confirm = (text: string, y: () => Promise<unknown>) =>
    a.setPop((p) => ({ k: 'choose', at: a.clock(), text, up: p ?? undefined, opts: { y: () => void a.run(y()) } }))
  // no empty value: enter on nothing typed saves none
  const secretAsk = (name: string, scope: string, save: (v: string) => Promise<unknown>) =>
    ask(
      t('tui.env.secretPrompt', { name, scope }),
      (v) => (v ? save(v) : Promise.reject(new Error(t('tui.env.secretPrompt', { name, scope })))),
      true,
    )
  // a host picked by its number (at most nine), then f(host)
  const pickHost = (text: string, hs: HostState[], f: (h: string) => unknown) =>
    hs.length === 1
      ? f(hs[0]!.name)
      : a.setPop((p) => ({
          k: 'choose',
          at: a.clock(),
          text: [text, ...hs.slice(0, 9).map((h, i) => `${i + 1} ${h.name}`)].join('\n'),
          up: p ?? undefined,
          opts: Object.fromEntries(hs.slice(0, 9).map((h, i) => [String(i + 1), () => f(h.name)])),
        }))
  // a held one's new value keeps it held: said, with its send asked
  const main = m.groups ? groupName(m.groups, m.groups.main) : '…'
  const putShared = (name: string, v: string) =>
    a.write
      .setSecret(name, v)
      .then((e) => !e.groups.length && confirm(t('env.heldSaved', { name, group: main }), () => a.write.send(name)))
  const addShared = () =>
    ask(t('tui.env.addShared'), async (line) => {
      const i = line.indexOf('='),
        name = (i < 0 ? line : line.slice(0, i)).trim()
      if (!NAME.test(name)) throw new Error(t('tui.env.addShared'))
      if (i < 0) return secretAsk(name, t('env.shared').toLowerCase(), (v) => putShared(name, v))
      if (!can.vars) throw new Error(t('settings.dockCopy'))
      return a.write.setVar(name, line.slice(i + 1).trimStart())
    })
  const shared = (r: EnvRow): Item => {
    const drop =
      r.kind === 'secret'
        ? m.hosts.filter((h) => canDropCopy(h, r.looks.find((x) => x.host === h.name)!.l, m.hosts))
        : []
    const lines: Cell[][] = [
      r.kind === 'secret'
        ? [
            [r.name, C.text],
            [`  ${t('vault.secret')}${r.agent ? ` · ${t('env.agentKey', { agent: r.agent })}` : ''}`, C.dim],
            [`  ${r.allChats ? `● ${t('env.allChats')}` : '○'}`, r.allChats ? C.text : C.dim],
            [`  ${r.held ? t('vault.held') : groupsWord(m.groups, r.groups)}`, C.dim],
          ]
        : [
            [`${r.name} = ${r.value}`, C.text],
            [`  ${groupsWord(m.groups, r.groups)}`, C.dim],
          ],
      r.looks
        .filter((x) => x.l.k !== 'none')
        .flatMap((x): Cell[] => [
          [`  ${x.host} `, C.dim],
          [vaultWord(x.l), C[vaultRole(x.l)]],
          ...(drop.some((h) => h.name === x.host)
            ? ([[`  ${t('tui.env.dropKey', { host: x.host })}`, C.dim]] as Cell[])
            : []),
        ]),
    ]
    const own = (host: string) =>
      r.kind === 'var'
        ? ask(`${host} ${r.name} = `, (x) => a.setEnv(host, r.name, x || null), false, r.value)
        : secretAsk(r.name, host, (v) => a.setOwnSecret(host, r.name, v))
    return {
      lines,
      left: r.name,
      right: '',
      keep: true,
      keys: {
        ...(can.secrets && { a: addShared }),
        ...(r.kind === 'secret'
          ? {
              ...(can.secrets
                && rowCan(r).replace && {
                  e: () => secretAsk(r.name, t('env.shared').toLowerCase(), (v) => putShared(r.name, v)),
                }),
              // a held one: s sends it to every host; one whose name dock.env holds as its own: no «Into all chats»
              ...(can.vars && rowCan(r).send && { s: () => void a.run(a.write.send(r.name)) }),
              ...(can.vars
                && rowCan(r).allChats && { space: () => void a.run(a.write.allChats(r.name, !r.allChats, r.groups)) }),
              ...(can.remove && {
                d: () => confirm(t('confirm.removeSecret', { name: r.name }), () => a.write.removeSecret(r, can.vars)),
              }),
            }
          : can.vars && {
              e: () => ask(`${r.name} = `, (x) => a.write.setVar(r.name, x, r.groups), false, r.value),
              d: () =>
                confirm(t('tui.env.removeAsk', { name: r.name, host: t('env.shared') }), () =>
                  a.write.setVar(r.name, null, r.groups),
                ),
            }),
        ...(can.vars
          && m.groups && {
            g: () => groupsPick(m.groups!, r.groups, (ids) => void a.run(a.write.setGroups(r, ids)), a),
          }),
        ...(rowCan(r).own && {
          o: () =>
            pickHost(
              t('env.own'),
              m.hosts.filter((h) => h.connected),
              own,
            ),
        }),
        ...(drop.length && {
          x: () =>
            pickHost(t('env.dropCopy', { host: '…' }), drop, (host) =>
              confirm(t('env.dropCopyAsk', { name: r.name, host }), () => a.write.dropCopy(host, r.name)),
            ),
        }),
      },
    }
  }
  const head: Item = {
    left: t('env.shared'),
    right: '',
    fg: C.text,
    keep: true,
    keys: can.secrets ? { a: addShared } : {},
  }
  const hostItems = m.hosts.flatMap((h): Item[] => {
    if (!h.connected) return [{ left: `${h.name} · ${t('vault.state.off')}`, right: '', fg: C.dim, keep: true }]
    const add = () =>
      ask(t('tui.env.addPrompt', { host: h.name }), async (line) => {
        const i = line.indexOf('=')
        const key = line.slice(0, i).trim()
        if (i < 1 || !NAME.test(key)) throw new Error(t('tui.env.addPrompt', { host: h.name }))
        await a.setEnv(h.name, key, line.slice(i + 1).trimStart() || null) // an empty value removes it
      })
    // the host's own values: over the shared ones first, then its own names (a group's own line is in Shared)
    // secret.list not read (in flight, or it failed): its own values of shared secrets, as vault.state said them
    const secrets =
      m.secrets[h.name]
      ?? rows.flatMap((r) =>
        r.kind === 'secret' && r.looks.some((x) => x.host === h.name && x.l.k === 'own') ? [{ name: r.name }] : [],
      )
    const mine = hostRows(rows, m.group[h.name], m.views[h.name]?.env ?? {}, secrets).filter((r) => r.from !== 'group')
    const sum = hostSum(rows, h.name)
    return [
      {
        left: sum
          ? `${h.name} · ${sum}`
          : t('tui.env.host', { host: h.name, n: mine.filter((r) => r.kind === 'var').length }),
        right: '',
        fg: C.dim,
        keep: true,
        keys: { a: add },
      },
      ...mine.map((r): Item => {
        const at = m.secrets[h.name]?.find((x) => x.name === r.name && x.from !== 'vault')
        return {
          id: `${h.name}/${hostRowId(r)}`, // a line that comes late (secret.list) does not move the cursor
          left:
            r.kind === 'var'
              ? `  ${r.name} = ${r.value ?? ''}`
              : `  ${r.name}  ${t('vault.secret')}${at ? ` · ${t('settings.secrets.updated', { date: dateText(at.updatedAt) })}` : ''}`,
          right: r.from === 'over' ? t('env.over') : '',
          keep: true,
          keys: {
            a: add,
            e: () =>
              r.kind === 'var'
                ? ask(`${h.name} ${r.name} = `, (x) => a.setEnv(h.name, r.name, x || null), false, r.value ?? '')
                : secretAsk(r.name, h.name, (v) => a.setOwnSecret(h.name, r.name, v)),
            d: () =>
              confirm(t('tui.env.removeAsk', { name: r.name, host: h.name }), () =>
                r.kind === 'var' ? a.setEnv(h.name, r.name, null) : a.setOwnSecret(h.name, r.name, null),
              ),
          },
        }
      }),
    ]
  })
  const err: Item[] = m.err ? [{ left: m.err, right: '', fg: C.err, keep: true }] : []
  return [head, ...err, ...rows.map(shared), ...hostItems, ...(m.lab ? fileRows(m, a) : [])]
}

function fileRows({ source, v, st, hosts, groups, group }: VaultModel, a: VaultActions): Item[] {
  const keys = {
    f: () =>
      a.setPop((p) => ({ k: 'rename', text: t('tui.vault.filePrompt'), q: '', up: p ?? undefined, save: a.addFile })),
  }
  const head: Item[] = [
    { left: `${t('vault.files')} · ${t('settings.experimental')}`, right: '', fg: C.text, keep: true, keys },
    { left: t('vault.plain', { host: source }), right: '', fg: C.warn, keep: true, keys },
  ]
  const files = (v?.entries ?? []).filter((e) => e.kind === 'file')
  const row = (e: VaultEntry): Item => {
    const per = hosts.map((h) => ({ h, l: vaultLook(e, h, st[h.name], group[h.name]) }))
    const own = per.filter((x) => x.l.k === 'conflict')
    const status = vaultRow(
      e,
      per.map((x) => ({ host: x.h.name, l: x.l })),
    )
    const lines: Cell[][] = [
      [
        [e.name, C.text],
        [`  ${t('vault.file', { mode: (e.mode ?? 0o600).toString(8).padStart(4, '0') })}`, C.dim],
        [`  ${status.word}`, C[status.role]],
        [`  ${groupsWord(groups, e.groups)}`, C.dim],
      ],
      ...(per.some((x) => x.l.k !== 'none')
        ? [
            per
              .filter((x) => x.l.k !== 'none')
              .flatMap((x): Cell[] => [
                [`  ${x.h.name} `, C.dim],
                [vaultWord(x.l), C[vaultRole(x.l)]],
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
        ...(groups && { g: () => groupsPick(groups, e.groups, (ids) => void a.run(a.assign(e, ids)), a) }),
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
    ...head,
    ...(files.length ? files.map(row) : [{ left: t('vault.none'), right: '', fg: C.dim, keep: true, keys }]),
  ]
}

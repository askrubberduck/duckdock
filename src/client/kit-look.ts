import { t, tn } from '../i18n/index.ts'
import {
  HostError,
  type HostKit,
  KIT_BUSY,
  type KitAsk,
  type GroupId,
  groupOf,
  type HostGroups,
  onGroup,
  type KitExec,
  MAIN_NAME,
  type KitReview,
  type KitScript,
  type KitTool,
  type KitTools,
  type LibraryKit,
  type LibraryState,
  reservedSecret,
  type VaultEntry,
  type VaultHostState,
} from '../protocol.ts'
import type { Moves, Stuck } from './kit-sync.ts'
import { AGENT_NAME, type Role } from './look.ts'
// A kit on a host as the app and the TUI show it (Settings › Kits, the TUI's kits): one word from the library's kit,
// the host and its kit.status. Free of node and zod: the app bundles it.
import { setupLines } from './setup-kit.ts'
import { dockHub, state, timer } from './store.ts'
import type { HostState } from './types.ts'

// The kits' source, the library's host: the hub, if there is one, else this computer. null: a host names a hub
// that none here has shown yet (its connect still to come): no library to read or place from till it shows.
export const kitSource = (hosts: Pick<HostState, 'name' | 'hub' | 'member'>[] = state.hosts): string | null =>
  dockHub(hosts) ?? (hosts.some(hubPlaced) ? null : 'local')
// A group's name to show; a group gone reads as main, as groupOf does. Main keeps its first name (MAIN_NAME) in the
// human's language till the human renames it.
export const groupName = (g: HostGroups, id: GroupId | undefined) => {
  const x = groupOf(g, id),
    name = g.groups[x]!.name
  return x === g.main && name === MAIN_NAME ? t('groups.main') : name
}
// The groups to pick from, main first.
export const groupList = (g: HostGroups) =>
  [g.main, ...(Object.keys(g.groups) as GroupId[]).filter((id) => id !== g.main)].map((id) => ({
    id,
    name: groupName(g, id),
  }))
// A kit's or a vault entry's groups as one line ('—': none, or the groups not read yet).
export const groupsWord = (g: HostGroups | null, ids: readonly GroupId[]) =>
  (g
    && groupList(g)
      .filter((x) => ids.includes(x.id))
      .map((x) => x.name)
      .join(', '))
  || '—'
// The groups page's rows, the app's and the TUI's: each group's hosts (by their kit.status group, groupOf), kits,
// folders, and variables (its env's names and its vault secrets).
export const groupRows = (
  g: HostGroups,
  o: { group: Record<string, GroupId>; kits: LibraryKit[]; entries: VaultEntry[] },
) =>
  groupList(g).map(({ id, name }) => ({
    id,
    name,
    hosts: Object.keys(o.group).filter((h) => o.group[h] === id),
    kits: o.kits.filter((k) => onGroup(k.groups, id)).map((k) => k.name),
    folders: Object.keys(g.groups[id]?.folders ?? {}),
    vars: [
      ...new Set([
        ...Object.keys(g.groups[id]?.env ?? {}),
        ...o.entries.filter((e) => e.kind === 'secret' && onGroup(e.groups, id)).map((e) => e.name),
      ]),
    ],
  }))
// ids with id on or off.
export const toggleGroup = (ids: readonly GroupId[], id: GroupId) =>
  ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]
// A hub places this host's kits: it is a hub's member and no hub itself.
export const hubPlaced = (h: Pick<HostState, 'hub' | 'member'>) => !!h.member?.name && !h.hub?.length

// A hub with members is not removed while it answers: its members, its library and its claims would be without one.
export function refuseHub(hosts: Pick<HostState, 'name' | 'connected' | 'hub'>[], name: string) {
  if (hosts.some((h) => h.name === name && h.connected && h.hub?.length))
    throw new HostError('refused', t('hub.removeRefused', { name }))
}

// The banner over the kits while a hub's move is not done, or two libraries keep one from starting; '': none. fresh:
// the hosts Start again is offered on (hostd refuses it on a library that moves away).
export const moveBanner = (
  lib: LibraryState | null | undefined,
  src: string,
  { stuck, other }: Moves,
): { text: string; fresh: string[] } => {
  if (!lib?.pending) {
    if (stuck) return { text: t('kits.stuck', { from: stuck.host, to: stuck.to }), fresh: [] }
    return other ? { text: t('kits.other', { host: src, other }), fresh: [other, src] } : { text: '', fresh: [] }
  }
  const at = { from: lib.pending, to: src }
  if (!lib.frozen) return { text: t(lib.move ? 'kits.pending' : 'kits.stopped', at), fresh: [src] }
  return { text: t(lib.wiped ? 'kits.wiped' : 'kits.frozen', { from: src, to: lib.pending }), fresh: [] }
}

// Stop the move's confirm.
export const stopAsk = (x: Stuck) => t(x.dead ? 'kits.stopAskDead' : 'kits.stopAsk', { from: x.host, to: x.to })

// Start again's confirm on host: the text, and the marks it was shown for (hostd refuses it once they changed). Only the
// source's own takes kits and secrets off the hosts.
export const freshAsk = (lib: LibraryState | null | undefined, src: string, host: string) => {
  const p = host === src ? lib?.pending : undefined,
    move = p && lib?.move
  return {
    host,
    text: p
      ? t('kits.freshAsk', { from: p, host })
      : t(host === src ? 'kits.eraseSourceAsk' : 'kits.eraseAsk', { host }),
    seen: { ...(p && { pending: p }), ...(move && { move }) },
  }
}

// A kit's name as its file's (KIT_NAME in src/kit-schema.ts): Cyrillic spelled in Latin, the rest lower case, runs of
// anything else one -. '': nothing of it left.
const LAT: Record<string, string> = Object.fromEntries(
  [...'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'].map((c, i) => [
    c,
    'a b v g d e e zh z i y k l m n o p r s t u f h ts ch sh sch  y  e yu ya'.split(' ')[i] ?? '',
  ]),
)
export const kitSlug = (title: string) =>
  [
    ...title
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, ''),
  ]
    .map((c) => LAT[c] ?? c)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 41)
    .replace(/-+$/, '')

// A library kit's [tools], one line by kind (the wizard's My kits, Settings › Kits, the TUI's kits): '' none.
export const kitToolsLine = (tools: KitTools | undefined) =>
  (['items', 'pkg', 'npm', 'bin'] as const)
    .filter((k) => tools?.[k]?.length)
    .map((k) => `${k === 'items' ? '' : `${k}: `}${tools![k]!.join(', ')}`)
    .join(' · ')

// none: not on this host; off: the host is not connected; hub: its hub places it; approve: no version of it may go yet
// (it runs programs the human has not approved, or an agent made it); pending: not placed yet; conflicts: n paths left as they were;
// asks: a tool's run or install.sh waits for an answer (tool: its name, install.sh's step); password: a tool's install
// wants an admin's password (tool: its name); failed: a tool's install or install.sh
// failed (tool: their names); unknown: hostd stopped while install.sh ran; running: a tool waits or runs, or install.sh
// runs (step: install.sh's item, else the running tool, from: its start; n of of: install.sh's items); secrets: n names
// it lacks;
// ok: placed.
type KitHostLook =
  | { k: 'none' | 'off' | 'hub' | 'approve' | 'pending' | 'unknown' | 'ok' }
  | { k: 'running'; step?: string; n?: number; of?: number; from?: number }
  | { k: 'conflicts' | 'secrets'; n: number }
  | { k: 'password' | 'asks' | 'failed'; tool: string }

// A tool waits, runs or asks, or install.sh does.
export const kitRuns = (have: HostKit | undefined) =>
  !!have && [...have.tools, ...(have.script ? [have.script] : [])].some((x) => KIT_BUSY.has(x.state))
// group: the host's (groupOf of its kit.status'); none while not read: the kit counts as its till then.
export function kitHostLook(
  k: LibraryKit,
  h: HostState,
  have: HostKit | undefined,
  group: GroupId | undefined,
): KitHostLook {
  const on = !!k.groups.length && (group === undefined || onGroup(k.groups, group))
  if (!on && !have) return { k: 'none' }
  if (!h.connected) return { k: 'off' }
  if (hubPlaced(h)) return { k: 'hub' }
  if (on && !k.ready && !have) return { k: 'approve' }
  if (on && k.ready && !k.missing && (!have || have.version !== k.ready.version)) return { k: 'pending' }
  if (have?.conflicts.length) return { k: 'conflicts', n: have.conflicts.length }
  const q = have && kitAsk(have)
  if (q) return { k: 'asks', tool: q.name }
  const pw = have?.tools.find((t) => t.state === 'password')
  if (pw) return { k: 'password', tool: pw.name }
  if (have && kitRuns(have)) return runLook(have)
  if (have?.script?.state === 'unknown') return { k: 'unknown' }
  const broken = [
    ...(have?.tools ?? []).filter((x) => x.state === 'failed' || x.state === 'conflict').map((x) => x.name),
    ...(have?.script?.state === 'failed' ? ['install.sh'] : []),
  ]
  if (broken.length) return { k: 'failed', tool: broken.join(', ') }
  if (have?.missingSecrets.length) return { k: 'secrets', n: have.missingSecrets.length }
  return { k: 'ok' }
}
// Its installs run one at a time: install.sh's if that runs, else the tool's; none yet (all queued), no step.
function runLook({ tools, script: s }: HostKit): KitHostLook {
  if (s?.state === 'running')
    return { k: 'running', step: s.step ?? 'install.sh', ...(s.n && { n: s.n, of: s.of }), from: s.at }
  const x = tools.find((y) => y.state === 'running')
  return { k: 'running', ...(x && { step: x.name, from: x.at }) }
}
// What waits for the human: a conflict, a missing secret, a version to approve (the nav's count).
// Its word, the app's and the TUI's.
export const kitWord = (l: KitHostLook) =>
  l.k === 'conflicts' || l.k === 'secrets'
    ? t(`kits.state.${l.k}`, { n: l.n })
    : l.k === 'password' || l.k === 'asks' || l.k === 'failed'
      ? t(`kits.state.${l.k}`, { tool: l.tool })
      : l.k === 'running' && l.step
        ? l.n && l.of
          ? t('kits.state.stepOf', { step: l.step, n: l.n, of: l.of })
          : t('kits.state.step', { step: l.step })
        : t(`kits.state.${l.k}`)
// Its colour role: placed ok; running accent; waiting on the human warn; broken err; the rest dim.
export const kitRole = (l: KitHostLook): Role =>
  l.k === 'ok'
    ? 'ok'
    : l.k === 'running'
      ? 'accent'
      : ['conflicts', 'approve', 'password', 'asks', 'unknown'].includes(l.k)
        ? 'warn'
        : l.k === 'secrets' || l.k === 'failed'
          ? 'err'
          : 'muted'
// A library kit's row, by what needs the human first: its file gone, a version to approve, a host's conflict, a
// host's other trouble, then where it is (on n of its hosts, left on its hosts by an older build: kept, or nowhere).
// host: the host the word names.
export function kitRow(k: LibraryKit, looks: { host: string; l: KitHostLook }[]) {
  const on = looks.filter((x) => x.l.k !== 'none')
  const bad = (f: (l: KitHostLook) => boolean) => on.find((x) => f(x.l))
  const conflict = bad((l) => l.k === 'conflicts'),
    other = bad((l) => kitNeeds(l))
  const state: 'missing' | 'approve' | 'conflict' | 'trouble' | 'kept' | 'nowhere' | 'placed' = k.missing
    ? 'missing'
    : k.approve
      ? 'approve'
      : conflict
        ? 'conflict'
        : other
          ? 'trouble'
          : k.kept
            ? 'kept'
            : !k.groups.length
              ? 'nowhere'
              : 'placed'
  const x = conflict ?? other
  const word =
    state === 'missing'
      ? t('kits.fileGone')
      : state === 'approve'
        ? t('kits.state.approve')
        : x && (state === 'conflict' || state === 'trouble')
          ? `${kitWord(x.l)} · ${x.host}`
          : state === 'kept'
            ? t('kits.kept')
            : state === 'nowhere'
              ? t('kits.hostsNone')
              : t('kits.onOf', { n: on.filter((y) => y.l.k === 'ok').length, of: on.length })
  // Placed is green only once every host it is for has it, as a vault entry's.
  const role: Role =
    state === 'missing'
      ? 'err'
      : state === 'approve' || state === 'conflict'
        ? 'warn'
        : x
          ? kitRole(x.l)
          : state === 'nowhere' || state === 'kept'
            ? 'muted'
            : on.every((y) => y.l.k === 'ok')
              ? 'ok'
              : 'text'
  return { state, word, role, host: x?.host }
}
const kitNeeds = (l: KitHostLook) =>
  ['conflicts', 'secrets', 'approve', 'password', 'asks', 'failed', 'unknown'].includes(l.k)

// What of a kit on a host waits for an answer (kit.answer's tool: kind:name; none: its install.sh), first a tool's.
// name: the tool's, install.sh's step, else install.sh.
export function kitAsk(have: HostKit): { tool?: string; name: string; argv?: string[]; ask: KitAsk } | null {
  const x = have.tools.find((y): y is KitTool & { ask: KitAsk } => y.state === 'asks' && !!y.ask)
  if (x) return { tool: `${x.kind}:${x.name}`, name: x.name, ...(x.argv && { argv: x.argv }), ask: x.ask }
  const s = have.script
  return s?.state === 'asks' && s.ask ? { name: s.step ?? 'install.sh', ask: s.ask } : null
}
// A question's quick answers from its last line: [Y/n] or [y/N] Yes and No, (a/b) each word. [value, label].
export function askChoices(text: string): [string, string][] {
  const last = text.trimEnd().split('\n').at(-1) ?? ''
  const yn = last.match(/\[([Yy])\/([Nn])\]/)
  if (yn)
    return [
      [yn[1]!, t('ke.q.yes')],
      [yn[2]!, t('ke.q.no')],
    ]
  const alt = last.match(/\(([\w-]+(?:\/[\w-]+)+)\)/)
  return alt ? alt[1]!.split('/').map((w) => [w, w]) : []
}

// A kit's tools on a host as its row shows them: each one not installed (it needs the human or still runs), then the
// installed ones as one line of counts (installed: none, no line).
export function kitToolSplit(tools: KitTool[]) {
  const ok = tools.filter((x) => x.state === 'ok'),
    plugins = ok.filter((x) => x.kind === 'plugin').length
  return {
    open: tools.filter((x) => x.state !== 'ok'),
    ok,
    installed: ok.length
      ? t('kits.installed', {
          what: [
            ok.length > plugins && tn('kits.nPrograms', ok.length - plugins),
            plugins && tn('kits.nPlugins', plugins),
          ]
            .filter(Boolean)
            .join(', '),
        })
      : '',
  }
}

// A kit's tool or its install.sh on a host (the wizard's kit rows, Settings › Kits' host row, the TUI's kits): its
// word, its colour role, and its time: an ended install's as text, a running one's start for an Elapsed (from). A
// plugin not installed waits for its agent's CLI on the host.
export function kitToolLook(x: {
  state: KitTool['state'] | KitScript['state']
  at?: number
  ms?: number
  kind?: KitTool['kind']
  agent?: KitTool['agent']
}): {
  role: Role
  word: string
  time?: string
  from?: number
} {
  if (x.kind === 'plugin' && x.state === 'missing')
    return { role: 'warn', word: t('kits.tool.needscli', { agent: x.agent ? AGENT_NAME[x.agent] : '' }) }
  const role: Role =
    x.state === 'ok'
      ? 'ok'
      : x.state === 'running'
        ? 'accent'
        : x.state === 'failed' || x.state === 'conflict'
          ? 'err'
          : x.state === 'password' || x.state === 'asks' || x.state === 'unknown'
            ? 'warn'
            : 'muted'
  const word = t(`kits.tool.${x.state}`)
  if (x.ms !== undefined) return { role, word, time: timer(x.ms, false) }
  return x.state === 'running' && x.at ? { role, word, from: x.at } : { role, word }
}

// Its install.sh's row among the tools (the app's host row, the TUI's kits): none while nothing of it ran, or unknown
// (the host's word says it).
export function kitScriptLook(s: KitScript | undefined) {
  if (!s || s.state === 'unknown') return null
  const l = kitToolLook(s)
  return {
    ...l,
    name: s.step ? `install.sh · ${s.step}` : 'install.sh',
    word: s.state === 'ok' || s.state === 'failed' ? t(`kits.script.${s.state}`) : l.word,
    why: s.why,
  }
}

// A line diff of two texts (install.sh in the approval): ' ' kept, '-' gone, '+' new. LCS: the scripts are short.
export function lineDiff(a: string, b: string): { op: ' ' | '-' | '+'; line: string }[] {
  const x = a ? a.split('\n') : [],
    y = b ? b.split('\n') : []
  const n = x.length,
    m = y.length
  const L = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      L[i]![j] = x[i] === y[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!)
  const out: { op: ' ' | '-' | '+'; line: string }[] = []
  let i = 0,
    j = 0
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) (out.push({ op: ' ', line: x[i++]! }), j++)
    else if (j < m && (i >= n || L[i]![j + 1]! >= L[i + 1]![j]!)) out.push({ op: '+', line: y[j++]! })
    else out.push({ op: '-', line: x[i++]! })
  }
  return out
}

// A kit's setup items and their commands, for its approval: the human's install (none: duckdock's) and the setup.
export const itemLines = (x: KitExec | null) =>
  (x?.items ?? []).flatMap((i) => [
    `tool ${i.name}`,
    ...setupLines(i.install).map((l) => `  ${i.name} install: ${l}`),
    ...setupLines(i.setup).map((l) => `  ${i.name} setup: ${l}`),
  ])
// What a version runs, a line each, for the approval's text.
const execText = (x: KitExec | null) => [
  ...itemLines(x),
  ...(x?.pkg ?? []).map((p) => `pkg ${p.name}`),
  ...(x?.npm ?? []).map((p) => `npm ${p.name}`),
  ...(x?.plugins ?? []).map((p) => `plugin: ${p.name}@${p.marketplace} (${p.agent})`),
  ...(x?.bin ?? []).map((b) => `bin ${b.name} ${b.url} ${Object.keys(b.sha256).join(' ')}`),
  ...Object.entries(x?.mcp ?? {}).map(
    ([n, m]) => `mcp ${n}: ${[m.command, ...(m.args ?? [])].join(' ')} repos ${m.repos.join(', ')}`,
  ),
]
export const reviewFiles = (r: KitReview) => [
  ...r.files.added.map((f) => `+ ${f}`),
  ...r.files.changed.map((f) => `~ ${f}`),
  ...r.files.removed.map((f) => `- ${f}`),
]
// The approval as text (the TUI's popup, the CLI's kit approve): what it runs, + new, - gone.
export function reviewText(r: KitReview) {
  const was = new Set(execText(r.from)),
    now = execText(r.to)
  const d = lineDiff(r.from?.install ?? '', r.to.install ?? '')
  return [
    ...now.map((l) => `${was.has(l) ? ' ' : '+'} ${l}`),
    ...[...was].filter((l) => !now.includes(l)).map((l) => `- ${l}`),
    ...(r.to.install !== null || r.from?.install ? ['install.sh', ...d.map((x) => `${x.op} ${x.line}`)] : []),
    t('kits.approve.files', {
      added: r.files.added.length,
      changed: r.files.changed.length,
      removed: r.files.removed.length,
    }),
    ...reviewFiles(r),
  ].join('\n')
}

// A vault entry on a host, the app's and the TUI's word: none: not for it; off; hub: its hub puts it; pending: not
// there yet; conflict: the host's own file is there (take or keep); kept: the human kept it; edited: the vault's
// changed there by hand (left as it is); own: the host's own secret acts over it; reserved: a name of duckdock's, on no
// host; ok: as the vault has it. refused: a path this host refuses (a link on its way, a folder there). missing: a shared
// variable names a secret the host lacks (env-list.ts).
export type VaultLook = {
  k:
    | 'none'
    | 'off'
    | 'hub'
    | 'pending'
    | 'conflict'
    | 'kept'
    | 'edited'
    | 'own'
    | 'reserved'
    | 'refused'
    | 'ok'
    | 'missing'
}
// group: the host's, as kitHostLook's (none: not read yet, counted as its).
export function vaultLook(
  e: VaultEntry,
  h: HostState,
  st: VaultHostState | undefined,
  group: GroupId | undefined,
): VaultLook {
  if (!e.groups.length || (group !== undefined && !onGroup(e.groups, group))) return { k: 'none' }
  if (!h.connected) return { k: 'off' }
  const wait = { k: hubPlaced(h) ? 'hub' : 'pending' } as const
  if (e.kind === 'secret') {
    if (reservedSecret(e.name)) return { k: 'reserved' }
    const x = st?.secrets[e.name]
    return x?.own ? { k: 'own' } : x?.sha256 === e.sha256 ? { k: 'ok' } : wait
  }
  const x = st?.files[e.name]
  if (!x?.sha256) return wait
  if (x.sha256 === 'other') return { k: 'refused' }
  if (x.kept) return { k: 'kept' }
  if (!x.ours) return { k: 'conflict' }
  if (x.ours !== x.sha256) return { k: 'edited' }
  return x.sha256 === e.sha256 && x.mode === (e.mode ?? 0o600) ? { k: 'ok' } : wait
}
export const vaultWord = (l: VaultLook) => t(`vault.state.${l.k}`)
export const vaultRole = (l: VaultLook): Role =>
  l.k === 'ok'
    ? 'ok'
    : l.k === 'conflict' || l.k === 'edited' || l.k === 'missing'
      ? 'warn'
      : l.k === 'pending'
        ? 'text'
        : 'muted'
// A vault entry's row: a host's conflict first (host: its name), then where it is (kept: an older build's, left on its
// hosts).
export function vaultRow(e: VaultEntry, looks: { host: string; l: VaultLook }[]) {
  const on = looks.filter((x) => x.l.k !== 'none')
  const c = on.find((x) => x.l.k === 'conflict')
  if (c)
    return { state: 'conflict' as const, word: `${vaultWord(c.l)} · ${c.host}`, role: 'warn' as Role, host: c.host }
  if (e.kept) return { state: 'kept' as const, word: t('kits.kept'), role: 'muted' as Role }
  if (!e.groups.length) return { state: 'nowhere' as const, word: t('kits.hostsNone'), role: 'muted' as Role }
  const ok = on.filter((x) => x.l.k === 'ok').length
  return {
    state: 'placed' as const,
    word: t('kits.onOf', { n: ok, of: on.length }),
    role: (ok === on.length ? 'ok' : 'text') as Role,
  }
}

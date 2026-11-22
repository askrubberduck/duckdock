// A kit on a host as the app and the TUI show it (Settings › Kits, the TUI's kits): one word from the library's kit,
// the host and its kit.status. Free of node and zod: the app bundles it.
import { t } from '../i18n/index.ts'
import {
  type HostKit,
  type KitExec,
  kitOn,
  type KitReview,
  type LibraryKit,
  type VaultEntry,
  type VaultHostState,
} from '../protocol.ts'
import { dockHub, state } from './store.ts'
import type { HostState } from './types.ts'

// The kits' source, the library's host: the hub, if there is one, else this computer. null: a host names a hub
// that none here has shown yet (its connect still to come): no library to read or place from till it shows.
export const kitSource = (hosts: Pick<HostState, 'name' | 'hub' | 'member'>[] = state.hosts): string | null =>
  dockHub(hosts) ?? (hosts.some((h) => h.member?.name) ? null : 'local')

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

// none: not on this host; off: the host is not connected; hub: its hub places it; approve: no version of it may go yet
// (it runs programs the human has not approved); pending: not placed yet; conflicts: n paths left as they were;
// password: a tool's install wants an admin's password (tool: its name); failed: a tool's install or install.sh
// failed; unknown: hostd stopped while install.sh ran; running: a tool or install.sh runs; secrets: n names it lacks;
// ok: placed.
export type KitHostLook =
  | { k: 'none' | 'off' | 'hub' | 'approve' | 'pending' | 'failed' | 'unknown' | 'running' | 'ok' }
  | { k: 'conflicts' | 'secrets'; n: number }
  | { k: 'password'; tool: string }

export function kitHostLook(k: LibraryKit, h: HostState, have: HostKit | undefined): KitHostLook {
  const on = kitOn(k.hosts, h.name)
  if (!on && !have) return { k: 'none' }
  if (!h.connected) return { k: 'off' }
  if (h.member?.name) return { k: 'hub' }
  if (on && !k.ready && !have) return { k: 'approve' }
  if (on && k.ready && !k.missing && (!have || have.version !== k.ready.version)) return { k: 'pending' }
  if (have?.conflicts.length) return { k: 'conflicts', n: have.conflicts.length }
  const pw = have?.tools.find((t) => t.state === 'password')
  if (pw) return { k: 'password', tool: pw.name }
  if (have?.script?.state === 'unknown') return { k: 'unknown' }
  if (have?.tools.some((t) => t.state === 'failed' || t.state === 'conflict') || have?.script?.state === 'failed')
    return { k: 'failed' }
  if (have?.tools.some((t) => t.state === 'running') || have?.script?.state === 'running') return { k: 'running' }
  if (have?.missingSecrets.length) return { k: 'secrets', n: have.missingSecrets.length }
  return { k: 'ok' }
}
// What waits for the human: a conflict, a missing secret, a version to approve (the nav's count).
// Its word, the app's and the TUI's.
export const kitWord = (l: KitHostLook) =>
  l.k === 'conflicts' || l.k === 'secrets'
    ? t(`kits.state.${l.k}`, { n: l.n })
    : l.k === 'password'
      ? t('kits.state.password', { tool: l.tool })
      : t(`kits.state.${l.k}`)
export const kitNeeds = (l: KitHostLook) =>
  ['conflicts', 'secrets', 'approve', 'password', 'failed', 'unknown'].includes(l.k)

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

// What a version runs, a line each, for the approval's text.
const execText = (x: KitExec | null) => [
  ...(x?.pkg ?? []).map((p) => `pkg ${p.name}`),
  ...(x?.npm ?? []).map((p) => `npm ${p.name}`),
  ...(x?.bin ?? []).map((b) => `bin ${b.name} ${b.url} ${Object.keys(b.sha256).join(' ')}`),
  ...Object.entries(x?.mcp ?? {}).map(
    ([n, m]) => `mcp ${n}: ${[m.command, ...(m.args ?? [])].join(' ')} repos ${m.repos.join(', ')}`,
  ),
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
  ].join('\n')
}

// A vault entry on a host, the app's and the TUI's word: none: not for it; off; hub: its hub puts it; pending: not
// there yet; conflict: the host's own is there (take or keep); kept: the human kept the host's own; edited: the vault's
// changed there by hand (left as it is); ok: as the vault has it.
// refused: a path this host refuses (a link on its way, a folder there).
export type VaultLook = { k: 'none' | 'off' | 'hub' | 'pending' | 'conflict' | 'kept' | 'edited' | 'refused' | 'ok' }
export function vaultLook(e: VaultEntry, h: HostState, st: VaultHostState | undefined): VaultLook {
  const on = kitOn(e.hosts, h.name)
  const x = e.kind === 'secret' ? st?.secrets[e.name] : st?.files[e.name]
  if (!on) return { k: 'none' }
  if (!h.connected) return { k: 'off' }
  if (h.member?.name) return { k: 'hub' }
  if (!x?.sha256) return { k: 'pending' }
  if (x.sha256 === 'other') return { k: 'refused' }
  const ours = e.kind === 'secret' ? st?.secrets[e.name]?.from === 'vault' : st?.files[e.name]?.ours
  if (x.kept) return { k: 'kept' }
  if (e.kind === 'file' && ours && ours !== x.sha256) return { k: 'edited' }
  if (!ours) return { k: 'conflict' }
  const modeOk = e.kind === 'secret' || st?.files[e.name]?.mode === (e.mode ?? 0o600)
  return { k: x.sha256 === e.sha256 && modeOk ? 'ok' : 'pending' }
}
export const vaultWord = (l: VaultLook) => t(`vault.state.${l.k}`)

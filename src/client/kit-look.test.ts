import { expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import { asGroupId } from '../ids.ts'
import type { HostKit, KitScript, KitTool, LibraryKit, VaultEntry } from '../protocol.ts'
import { askChoices, kitHostLook, kitToolLook, kitWord, vaultLook } from './kit-look.ts'
import { timer } from './store.ts'

const G = asGroupId('00000000-0000-4000-8000-000000000000')

// The one look of a kit's tool for the wizard, Settings › Kits and the TUI. Catches a state that reads as done or
// broken when it is not (queued as an error, a password as a plain failure), and a time on the wrong rows: a live
// one only while it runs (an Elapsed from its start), a fixed one only after it ended.
test('kitToolLook: a role for each tool state, a live time while it runs, a fixed one after it', () => {
  const at = 1_000
  const row = (x: Parameters<typeof kitToolLook>[0]) => {
    const l = kitToolLook(x)
    return [l.role, l.from ?? null, l.time ?? null]
  }
  expect({
    missing: row({ state: 'missing' }),
    queued: row({ state: 'queued' }),
    running: row({ state: 'running', at }),
    ok: row({ state: 'ok', at, ms: 65_000 }),
    okPresent: row({ state: 'ok' }),
    failed: row({ state: 'failed', at, ms: 2_000 }),
    password: row({ state: 'password', at, ms: 10 }),
    asks: row({ state: 'asks', at }),
    conflict: row({ state: 'conflict' }),
    unknown: row({ state: 'unknown' }),
    pluginNoCli: row({ state: 'missing', kind: 'plugin', agent: 'codex' }),
    pluginOk: row({ state: 'ok', kind: 'plugin', agent: 'codex', at, ms: 10 }),
  }).toEqual({
    missing: ['muted', null, null],
    queued: ['muted', null, null],
    running: ['accent', at, null],
    ok: ['ok', null, timer(65_000, false)],
    okPresent: ['ok', null, null],
    failed: ['err', null, timer(2_000, false)],
    password: ['warn', null, timer(10, false)],
    asks: ['warn', null, null], // waits for the human, its time in its question
    conflict: ['err', null, null],
    unknown: ['warn', null, null],
    pluginNoCli: ['warn', null, null], // its agent's CLI is not on the host
    pluginOk: ['ok', null, timer(10, false)],
  })
})

// A kit's word on its host while it runs and after. Catches a run hidden by what waits behind it, a count on a tool
// (it has none), a time from the wrong start, and a question or a password hidden by the run, and a run
// hidden by what failed before it.
test('kitHostLook: the running step, its count and start; a question and a password go first, what failed after it', () => {
  const kit = { name: 'k', version: 'v', groups: [G], ready: { version: 'v', exec: '' } } as unknown as LibraryKit
  const host = { name: 'h', connected: true, projects: [], workspaces: [], sessions: [] }
  const word = (tools: KitTool[], script?: KitScript, conflicts: unknown[] = []) => {
    const have = { name: 'k', version: 'v', conflicts, missingSecrets: [], tools, script } as unknown as HostKit
    const l = kitHostLook(kit, host, have, G)
    return [kitWord(l), l.k === 'running' ? (l.from ?? null) : null]
  }
  const queued: KitTool = { kind: 'npm', name: 'q', state: 'queued' },
    jq: KitTool = { kind: 'pkg', name: 'jq', state: 'running', at: 5 },
    bad: KitTool = { kind: 'npm', name: 'pyright', state: 'failed' },
    pw: KitTool = { kind: 'pkg', name: 'sudoer', state: 'password' }
  const run: KitScript = { state: 'running', at: 9 },
    at: KitScript = { ...run, step: 'gitleaks', n: 15, of: 27 },
    asks: KitScript = { ...at, state: 'asks', ask: { text: 'Go? ', at: 10 } }
  expect([
    word([queued]),
    word([jq, queued]),
    word([], run),
    word([], { ...run, step: 'own' }),
    word([], at),
    word([jq], { state: 'ok', at: 9, ms: 4 }),
    word([jq], at, [{}]),
    word([pw], asks),
    word([pw], at),
    word([bad], at),
    word([bad], { state: 'failed', at: 9 }),
    word([], { state: 'unknown', at: 9 }),
  ]).toEqual([
    [t('kits.state.running'), null],
    [t('kits.state.step', { step: 'jq' }), 5],
    [t('kits.state.step', { step: 'install.sh' }), 9],
    [t('kits.state.step', { step: 'own' }), 9],
    [t('kits.state.stepOf', { step: 'gitleaks', n: 15, of: 27 }), 9],
    [t('kits.state.step', { step: 'jq' }), 5],
    [t('kits.state.conflicts', { n: 1 }), null],
    [t('kits.state.asks', { tool: 'gitleaks' }), null],
    [t('kits.state.password', { tool: 'sudoer' }), null],
    [t('kits.state.stepOf', { step: 'gitleaks', n: 15, of: 27 }), 9],
    [t('kits.state.failed', { tool: 'pyright, install.sh' }), null],
    [t('kits.state.unknown'), null],
  ])
})

// A hub that also has a member mark places its own kits (hubPlaced, the strict form): its looks are its own, never
// "its hub places it". A member that is no hub waits for its hub.
test('hubPlaced: a host with both hub and member is no member in its kit and vault looks', () => {
  const kit = { name: 'k', version: 'v', groups: [G], ready: { version: 'v', exec: '' } } as unknown as LibraryKit
  const secret: VaultEntry = { id: 's', kind: 'secret', name: 'GH_TOKEN', sha256: 'x', groups: [G], at: 1 }
  const base = { connected: true, projects: [], workspaces: [], sessions: [] },
    member = { name: 'hub', epoch: 1 }
  const looks = (h: typeof base & { name: string; hub?: string[]; member?: typeof member }) => [
    kitHostLook(kit, h, undefined, G).k,
    vaultLook(secret, h, undefined, G).k,
  ]
  expect([
    looks({ ...base, name: 'm', member }),
    looks({ ...base, name: 'hub', hub: ['m'], member }),
    looks({ ...base, name: 'p' }),
  ]).toEqual([
    ['hub', 'hub'],
    ['pending', 'pending'],
    ['pending', 'pending'],
  ])
})

// The quick answers of a question, the app's buttons and the TUI's ←→: from its last line only. Catches a default
// (the capital) lost, a choice read from an earlier line, and a bracket that is no choice.
test('askChoices: [Y/n] and [y/N] Yes and No, (a/b) each word, else none', () => {
  const yes = t('ke.q.yes'),
    no = t('ke.q.no')
  const cases: [string, [string, string][]][] = [
    [
      'Do you want to continue? [Y/n] ',
      [
        ['Y', yes],
        ['n', no],
      ],
    ],
    [
      'Overwrite? [y/N]',
      [
        ['y', yes],
        ['N', no],
      ],
    ],
    [
      'codegraph 1.4.2\n? Install location (global/local) ›',
      [
        ['global', 'global'],
        ['local', 'local'],
      ],
    ],
    [
      '(a/b/c-d) pick',
      [
        ['a', 'a'],
        ['b', 'b'],
        ['c-d', 'c-d'],
      ],
    ],
    ['Continue? [Y/n]\nPassword: ', []],
    ['Name (default):', []],
    ['', []],
  ]
  for (const [text, want] of cases) expect([text, askChoices(text)]).toEqual([text, want])
})

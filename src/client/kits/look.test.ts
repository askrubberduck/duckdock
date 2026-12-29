import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import type { HostKit, KitScript, KitTool, LibraryKit, VaultEntry } from '../../protocol.ts'
import { asGroupId } from '../../protocol/ids.ts'
import { askChoices, kitHostLook, vaultLook } from './look.ts'

const G = asGroupId('00000000-0000-4000-8000-000000000000')

// A kit's word on its host while it runs and after. Catches a run hidden by what waits behind it, a count on a tool
// (it has none), a time from the wrong start, and a question or a password hidden by the run, and a run
// hidden by what failed before it.
test('kitHostLook: conflicts, a question and a password go before the run, a failure after it', () => {
  const kit = { name: 'k', version: 'v', groups: [G], ready: { version: 'v', exec: '' } } as unknown as LibraryKit
  const host = { name: 'h', connected: true, projects: [], workspaces: [], sessions: [] }
  const look = (tools: KitTool[], script?: KitScript, conflicts: unknown[] = []) => {
    const l = kitHostLook(
      kit,
      host,
      { name: 'k', version: 'v', conflicts, missingSecrets: [], tools, script } as unknown as HostKit,
      G,
    )
    return 'tool' in l ? [l.k, l.tool] : [l.k]
  }
  const queued: KitTool = { kind: 'npm', name: 'q', state: 'queued' },
    jq: KitTool = { kind: 'pkg', name: 'jq', state: 'running', at: 5 },
    bad: KitTool = { kind: 'npm', name: 'pyright', state: 'failed' },
    pw: KitTool = { kind: 'pkg', name: 'sudoer', state: 'password' }
  const run: KitScript = { state: 'running', at: 9, step: 'gitleaks', n: 15, of: 27 },
    asks: KitScript = { ...run, state: 'asks', ask: { text: 'Go? ', at: 10 } }
  expect([
    look([queued]),
    look([jq], { state: 'ok', at: 9, ms: 4 }),
    look([jq], run, [{}]),
    look([pw], asks),
    look([pw], run),
    look([bad], run),
    look([bad], { state: 'failed', at: 9 }),
    look([], { state: 'unknown', at: 9 }),
  ]).toEqual([
    ['running'],
    ['running'],
    ['conflicts'],
    ['asks', 'gitleaks'],
    ['password', 'sudoer'],
    ['running'],
    ['failed', 'pyright, install.sh'],
    ['unknown'],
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

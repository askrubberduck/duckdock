import { expect, test } from 'bun:test'

import { draftOf } from '../../client/rules-edit.ts'
import { t } from '../../i18n/index.ts'
import type { PermissionRule } from '../../settings-schema.ts'
import { editRule, permissionItems, subchatItems, type PermissionsActions } from './permissions.ts'
import type { Pop } from './pop.ts'

const deny: PermissionRule = { decision: 'deny', prefix: [['git'], ['push']], why: 'Пушит человек' }
const ask: PermissionRule = { decision: 'ask', prefix: [['rm']] }
const model = {
  hosts: [
    { name: 'local', connected: true },
    { name: 'gpu', connected: false },
  ],
  all: { rules: { rm: ask }, repos: [] },
  rules: {
    local: {
      rules: { push: deny },
      app: { rules: { rm: ask, push: deny } },
      repos: [{ name: 'duckdock', rules: [], ignored: 1 }],
    },
  },
}
function rows() {
  const saved: [string, PermissionRule | null][] = [],
    said: string[] = [],
    pops: Pop[] = [],
    reviewed: unknown[] = []
  const a: PermissionsActions = {
    save: async (_h, k, r) => void saved.push([k, r]),
    review: async (_h, c) => void reviewed.push(c),
    codexServer: async (_h, on) => void reviewed.push(on),
    agentRounds: async (_h, n) => void reviewed.push(n),
    write: async (_h, p) => void reviewed.push(p),
    say: (s) => void said.push(s),
    clock: () => 0,
    run: (p) => p,
    setPop: (p) => void pops.push(typeof p === 'function' ? p(null)! : p!),
  }
  return { items: permissionItems(model, a), a, saved, said, pops, reviewed }
}
const text = (lines?: unknown[][]) => (lines ?? []).map((l) => l.map((c) => (c as [string])[0]).join('')).join('\n')

test("/permissions: a host's rules, its repo's ignored allow, an off-line host; t tests a command", async () => {
  const { items: every, a, said, pops } = rows(),
    items = every.slice(4)
  expect(every.map((x) => text(x.lines))).toEqual([
    'All hosts  1 rule · no reviewer',
    expect.stringContaining('rm …'),
    expect.stringContaining('(m)'),
    expect.stringContaining('(n)'),
    'local  1 own rule · the rest as on all hosts',
    expect.stringMatching(/rm … {2}all hosts$/),
    expect.stringMatching(/git push … {2}Пушит человек$/),
    expect.stringContaining('duckdock'),
    expect.stringContaining('1'),
    expect.stringContaining('(m)'),
    expect.stringContaining('(o)'),
    expect.stringContaining('(n)'),
    expect.stringContaining('gpu'),
  ])
  // /subchats: the bounds of a chat's subchats, a key a row, then the task matrix, under each layer
  const spawn = [
    ...Array.from({ length: 7 }, () => expect.stringContaining('Agent starts')),
    ...Array.from({ length: 6 }, () => expect.stringContaining('Tasks')),
    expect.stringContaining(t('task.add')),
  ]
  expect(subchatItems(model, a).map((x) => text(x.lines))).toEqual([
    'All hosts',
    ...spawn,
    'local',
    ...spawn,
    expect.stringContaining('gpu'),
  ])
  // dock.json not safe to write: its row says why, with no key
  const [locked] = permissionItems({ hosts: [], rules: {}, all: { locked: 'why' } }, {} as PermissionsActions)
  expect([text(locked!.lines), locked!.keys]).toEqual(['All hosts\n  why', undefined])
  items[0]!.keys!.t!()
  await (pops.at(-1) as Extract<Pop, { k: 'rename' }>).save('git push origin main')
  expect(said.at(-1)).toContain('git push')
})

test('/permissions: a adds a rule through its answer, command and why; d deletes one after y', async () => {
  const { items: every, saved, pops } = rows(),
    items = every.slice(4)
  items[0]!.keys!.a!()
  ;(pops.at(-1) as Extract<Pop, { k: 'choose' }>).opts['1']!() // allow
  await (pops.at(-1) as Extract<Pop, { k: 'rename' }>).save('bun run test|check')
  await (pops.at(-1) as Extract<Pop, { k: 'rename' }>).save('') // no examples it must catch
  await (pops.at(-1) as Extract<Pop, { k: 'rename' }>).save('') // nor that it must not
  expect(saved.at(-1)![1]).toEqual({ decision: 'allow', prefix: [['bun'], ['run'], ['test', 'check']] })
  expect(items[1]!.keys!.d).toBeUndefined() // every host's: none to drop here
  items[2]!.keys!.d!()
  await (pops.at(-1) as Extract<Pop, { k: 'choose' }>).opts.y!()
  expect(saved.at(-1)).toEqual(['push', null])
})

test("/permissions: e edits a rule's examples; a failed one is said and its prompt opens again", async () => {
  const { items: every, saved, said, pops } = rows(),
    items = every.slice(4)
  const save = (v: string) => (pops.at(-1) as Extract<Pop, { k: 'rename' }>).save(v)
  items[2]!.keys!.e!()
  ;(pops.at(-1) as Extract<Pop, { k: 'choose' }>).opts['3']!() // deny
  await save('git push')
  await save('Пушит человек')
  await save('git push origin; git status')
  expect([said.at(-1), saved.length]).toEqual([`✕ ${t('perm.match')}: git status`, 0])
  expect((pops.at(-1) as Extract<Pop, { k: 'rename' }>).q).toBe('git push origin; git status')
  await save("git push origin 'a;b'")
  await save('git pull')
  const r = { ...deny, match: [['git', 'push', 'origin', 'a;b']], notMatch: [['git', 'pull']] }
  expect(saved.at(-1)).toEqual(['push', r])
  // edited again: the example comes back quoted, and saves as it was
  editRule(draftOf(r), async (x) => void saved.push(['again', x]), {
    clock: () => 0,
    setPop: (p) => void pops.push(p as Pop),
    say: () => {},
  })
  ;(pops.at(-1) as Extract<Pop, { k: 'choose' }>).opts['3']!()
  await save('git push')
  await save('Пушит человек')
  expect((pops.at(-1) as Extract<Pop, { k: 'rename' }>).q).toBe("git push origin 'a;b'")
  await save("git push origin 'a;b'")
  await save('git pull')
  expect(saved.at(-1)).toEqual(['again', r])
})

test("/permissions: m picks the host's reviewer as a factory gate's model, Off writing false; all hosts' Off none", async () => {
  const { items: every, pops, reviewed } = rows(),
    items = every.slice(4)
  items.find((x) => text(x.lines).includes('(m)'))!.keys!.m!()
  const pick = (pops.at(-1) as Extract<Pop, { k: 'menu' }>).pick!
  expect(pick.agents).toEqual(['claude'])
  await pick.set({ agent: 'claude', model: 'sonnet' })
  await pick.head![1]!.pick() // off here
  await pick.head![0]!.pick() // as on all hosts
  every.find((x) => text(x.lines).includes('(m)'))!.keys!.m!()
  await (pops.at(-1) as Extract<Pop, { k: 'menu' }>).pick!.head![0]!.pick()
  expect(reviewed).toEqual([{ agent: 'claude', model: 'sonnet' }, false, null, null])
})

import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import { asGroupId } from '../../ids.ts'
import { pasteActs } from '../paste.ts'
import type { Pop } from './pop.ts'
import { envItems } from './vault.ts'

const G = asGroupId('00000000-0000-4000-8000-000000000000')

const h = (name: string) => ({ name, connected: true, projects: [], workspaces: [], sessions: [] })
const sha = 'a'.repeat(64)
// the rows above the vault's files
const env = (rows: ReturnType<typeof envItems>) =>
  rows.slice(
    0,
    rows.findIndex((r) => r.left.startsWith(t('vault.files'))),
  )

const did: unknown[][] = []
const at: { pop: Pop | null } = { pop: null } // set by the rows' keys
const rec =
  (k: string) =>
  async (...x: unknown[]) =>
    void did.push([k, ...x])
const acts = {
  setEnv: rec('setEnv'),
  setOwnSecret: rec('setOwnSecret'),
  write: {
    setVar: rec('setVar'),
    allChats: rec('allChats'),
    setSecret: async (...x: [string, string]) => (did.push(['setSecret', ...x]), { groups: x[0] === 'OLD' ? [] : [G] }),
    removeSecret: rec('removeSecret'),
    send: rec('send'),
    setGroups: rec('setGroups'),
    dropCopy: rec('dropCopy'),
  },
  addFile: rec('addFile'),
  assign: rec('assign'),
  remove: rec('remove'),
  take: rec('take'),
  keep: rec('keep'),
  clock: () => 0,
  run: (p: Promise<unknown>) => p,
  setPop: (p: Pop | null | ((m: Pop | null) => Pop | null)) => void (at.pop = typeof p === 'function' ? p(at.pop) : p),
}
const rename = () => {
  const p = at.pop
  if (p?.k !== 'rename') throw new Error('no prompt')
  return p
}

test("/env: Shared first (a secret's value typed hidden, space into all chats), then each host's own over them and its variables", async () => {
  did.length = 0
  at.pop = null
  const model = (copy: boolean) => ({
    source: 'local',
    err: '',
    v: {
      entries: [
        { id: 's1', kind: 'secret' as const, name: 'GH_TOKEN', sha256: sha, groups: [G], at: 1 },
        { id: 's2', kind: 'secret' as const, name: 'OLD', sha256: sha, groups: [], at: 1 }, // held, dock.env's name too
      ],
    },
    st: { vps: { secrets: { GH_TOKEN: { sha256: sha } }, files: {}, owned: { secrets: ['GH_TOKEN'], files: [] } } },
    hosts: [h('vps')],
    groups: {
      main: G,
      groups: { [G]: { name: 'Main', env: { NODE_ENV: 'development', OLD: 'literal' }, mcp: {}, at: 1 } },
    },
    copy,
    group: { vps: G },
    views: { vps: { env: { NODE_ENV: 'production', B: '2' }, app: {} } },
    secrets: { vps: [] },
  })
  const rows = envItems(model(false), acts)
  expect(env(rows).map((r) => [r.left, r.right])).toEqual([
    [t('env.shared'), ''],
    ['GH_TOKEN', ''],
    ['OLD', ''],
    ['NODE_ENV', ''],
    ['OLD', ''],
    [`vps · ${t('env.ownCount', { n: 1 })}`, ''],
    ['  NODE_ENV = production', t('env.over')],
    ['  B = 2', ''],
  ])
  rows[1]!.keys!.e!()
  expect(rename().hide).toBe(true)
  await expect(rename().save('')).rejects.toThrow() // no empty value
  // the hidden prompt has no input of its own: a terminal's paste goes into its value; more lines are refused
  const paste = pasteActs({
    mode: { current: { escAt: 0 } },
    prompt: { current: {} },
    qRef: { current: {} },
    popRef: { current: at.pop },
    setPop: acts.setPop,
  } as never)
  const put = (s: string) => paste.onPaste({ bytes: new TextEncoder().encode(s) } as never)
  expect([put('new-\r\ntoken'), rename().q]).toEqual([true, ''])
  expect([put('new-token\r\n'), rename().q]).toEqual([true, 'new-token'])
  await rename().save(rename().q)
  rows[1]!.keys!.space!()
  // a held one whose name dock.env holds: s sends it or d deletes it, no more; a new value added keeps it held, and says so
  expect(Object.keys(rows[2]!.keys!)).toEqual(['a', 's', 'd', 'g'])
  rows[2]!.keys!.s!()
  at.pop = null
  rows[2]!.keys!.a!()
  await rename().save('OLD')
  await rename().save('old-value')
  const p = at.pop as Pop | null
  if (p?.k !== 'choose') throw new Error('no question')
  expect(p.text).toBe(t('env.heldSaved', { name: 'OLD', group: t('groups.main') }))
  p.opts.y!()
  at.pop = null
  rows[0]!.keys!.a!()
  await rename().save('LOG=info')
  rows[0]!.keys!.a!()
  await rename().save('NPM_TOKEN') // a name alone: a secret, its value asked hidden next
  expect(rename().hide).toBe(true)
  await rename().save('npm-value')
  expect(did).toEqual([
    ['setSecret', 'GH_TOKEN', 'new-token'],
    ['allChats', 'GH_TOKEN', true, [G]],
    ['send', 'OLD'],
    ['setSecret', 'OLD', 'old-value'],
    ['send', 'OLD'],
    ['setVar', 'LOG', 'info'],
    ['setSecret', 'NPM_TOKEN', 'npm-value'],
  ])
  // a moved panel's copy: All hosts takes no edit
  const ro = envItems(model(true), acts)
  expect([ro[0]!.keys, Object.keys(ro[1]!.keys!), Object.keys(ro[2]!.keys!)]).toEqual([{}, ['o'], []])
})

// Regression: the TUI built a host's own lines by name alone, so an own secret beside its variable, or one with no shared
// name, was not listed; now hostRows (src/client/env-list.ts) builds them, as the app's host tab does
test("/env: a host's own secret and its variable are two lines, an own-only secret shows, a vault copy is not own", () => {
  did.length = 0
  at.pop = null
  const rows = envItems(
    {
      source: 'local',
      err: '',
      v: { entries: [{ id: 's1', kind: 'secret' as const, name: 'GH_TOKEN', sha256: sha, groups: [G], at: 1 }] },
      st: {},
      hosts: [h('vps')],
      groups: { main: G, groups: { [G]: { name: 'Main', env: {}, mcp: {}, at: 1 } } },
      copy: false,
      group: { vps: G },
      views: { vps: { env: { GH_TOKEN: '${secret:GH_TOKEN}' }, app: {} } },
      secrets: {
        vps: [
          { name: 'GH_TOKEN', updatedAt: 0 },
          { name: 'API_KEY', updatedAt: 0 },
          { name: 'NPM_TOKEN', updatedAt: 0, from: 'vault' as const },
        ],
      },
    },
    acts,
  )
  const day = ` · ${t('settings.secrets.updated', { date: new Date(0).toLocaleDateString() })}`
  expect(
    env(rows)
      .slice(3)
      .map((r) => [r.left, r.right]),
  ).toEqual([
    [`  GH_TOKEN  ${t('vault.secret')}${day}`, t('env.over')],
    ['  GH_TOKEN = ${secret:GH_TOKEN}', ''],
    [`  API_KEY  ${t('vault.secret')}${day}`, ''],
  ])
  // an own-only secret: a new value typed hidden, its removal confirmed
  rows[5]!.keys!.e!()
  expect(rename().hide).toBe(true)
  void rename().save('v')
  at.pop = null
  rows[5]!.keys!.d!()
  const p = at.pop as Pop | null
  if (p?.k !== 'choose') throw new Error('no question')
  expect(p.text).toBe(t('tui.env.removeAsk', { name: 'API_KEY', host: 'vps' }))
  p.opts.y!()
  expect(did).toEqual([
    ['setOwnSecret', 'vps', 'API_KEY', 'v'],
    ['setOwnSecret', 'vps', 'API_KEY', null],
  ])
})

test("/env: a host's own value of a shared secret shows before secret.list answers", () => {
  const rows = envItems(
    {
      source: 'local',
      err: '',
      v: { entries: [{ id: 's1', kind: 'secret' as const, name: 'GH_TOKEN', sha256: sha, groups: [G], at: 1 }] },
      st: {
        vps: {
          secrets: { GH_TOKEN: { sha256: sha, own: true as const } },
          files: {},
          owned: { secrets: [], files: [] },
        },
      },
      hosts: [h('vps')],
      groups: { main: G, groups: { [G]: { name: 'Main', env: {}, mcp: {}, at: 1 } } },
      copy: false,
      group: { vps: G },
      views: { vps: { env: {}, app: {} } },
      secrets: {},
    },
    acts,
  )
  expect(
    env(rows)
      .slice(3)
      .map((r) => [r.left, r.right]),
  ).toEqual([[`  GH_TOKEN  ${t('vault.secret')}`, t('env.over')]])
})

import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { SessionEvent, SettingsView } from '../protocol.ts'
import { chat, cleanup, client, manual, start, temp, until, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)

test("the rules answer an ask chat's request before the human: the call and the rule stay in the log; a repo's allow is ignored", async () => {
  const home = await temp(),
    m = manual(),
    c = await client((await start(home, m.factory)).path),
    dir = await temp()
  mkdirSync(join(dir, '.duckdock'))
  writeFileSync(
    join(dir, '.duckdock', 'settings.toml'),
    '[permissions.rules.curl]\ndecision = "allow"\nprefix = [["curl"]]\n\n[permissions.rules.push]\ndecision = "ask"\nprefix = [["git"], ["push"]]\n',
  )
  await c.call('settings.setHost', {
    patch: {
      permissions: {
        rules: {
          push: { decision: 'deny', prefix: [['git'], ['push']], why: 'Пушит человек' },
          ls: { decision: 'allow', prefix: [['ls']] },
        },
      },
    },
  })
  const s = await chat(c, dir, 'folder', { permission: 'ask' })
  const project = s.workspace.projectId
  const hash = (await c.call<SettingsView>('settings.get', { project })).trust!.hash
  await c.call('settings.trust', { project, hash })
  const v = await c.call<SettingsView>('settings.get', { project })
  // the repo's push of the same name stays beside the host's, never over it
  expect(v.effective.permissions?.rules).toMatchObject({
    'host/push': { decision: 'deny' },
    'host/ls': { decision: 'allow' },
    'file/push': { decision: 'ask' },
  })
  expect(v.warning).toContain("project.permissions.rules.curl: a repo's file may only ask or deny")
  await c.call('session.send', { session: s.id, text: 'go' })
  await until(() => m.seen.starts.length > 0, 5000, 'the agent')
  const ask = (id: string, command: string) =>
    m.emit({ type: 'approval_request', id, tool: 'Bash', input: { command } })
  ask('a', 'git push origin main')
  ask('b', "/bin/zsh -lc 'ls -la'") // codex's
  ask('c', 'curl example.com') // the repo's allow holds nothing
  await waitStatus(c, s.id, 'needs-approval')
  expect(m.seen.approved).toEqual([
    ['a', 'deny'],
    ['b', 'allow'],
  ])
  const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(es.filter((e) => e.type === 'approval_resolved')).toMatchObject([
    { id: 'a', decision: 'deny', by: 'rule', rule: 'git push', message: 'Пушит человек' },
    { id: 'b', decision: 'allow', by: 'rule', rule: 'ls' },
  ])
  expect((await waitStatus(c, s.id, 'needs-approval')).approval).toMatchObject({ id: 'c' })
  c.close()
})

test("a rule's edit replaces it whole: the old one's tool, why and examples do not stay", async () => {
  const c = await client((await start(await temp())).path)
  const was = { decision: 'deny', tool: 'Bash', why: 'x', match: [['Bash']] }
  await c.call('settings.setHost', { patch: { permissions: { rules: { k: was } } } })
  await c.call('settings.setHost', {
    patch: { permissions: { rules: { k: { decision: 'allow', prefix: [['ls']] } } } },
  })
  const v = await c.call<SettingsView>('settings.get', {})
  expect(v.host.permissions?.rules).toEqual({ k: { decision: 'allow', prefix: [['ls']] } })
  c.close()
})

/** @jsxImportSource react */
import { afterEach, expect, test } from 'bun:test'

import { install, installing } from '../client/installs.ts'
import { noticeActs, resetStore, state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { InstallButton } from './agents.tsx'
import { html } from './factory-harness.tsx'

afterEach(() => resetStore())

// Install runs hidden (client/installs.ts): the pressed button is a disabled spinner meanwhile; a failure is an error
// toast whose Show log opens the log.
test('Install: a spinner while it runs hidden; failed: the toast with Show log', async () => {
  let end = (_: number) => {}
  const client = {
    call: async (_: string, m: string) => (m === 'host.status' ? { tools: { graphify: null } } : null),
    hidden: () => new Promise<number>((r) => (end = r)),
  }
  const logs: string[] = []
  const button = () =>
    html(
      <InstallButton
        tool="graphify"
        host="box"
        install={() => {}}
      />,
    )
  expect(button()).toContain(t('install.button'))
  const p = install(client as never, 'box', 'graphify', undefined, {
    done() {},
    log: (k) => void logs.push(k),
    term() {},
  })
  while (!installing('box/graphify')) await Bun.sleep(1)
  expect(button()).toContain(t('install.installing'))
  expect(button()).toContain('disabled')
  end(1)
  await p
  expect(button()).not.toContain(t('install.installing'))
  const n = state.notices.at(-1)!
  expect([n.level, n.text, noticeActs.get(n.id)?.label]).toEqual([
    'error',
    t('install.fail', { tool: 'graphify', host: 'box', code: 1 }),
    t('install.showLog'),
  ])
  noticeActs.get(n.id)!.run()
  expect(logs).toEqual(['box/graphify'])
})

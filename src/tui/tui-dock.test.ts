import { expect, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { until } from '../test-hostd.ts'
import { onOwnHostd } from './tui-harness.ts'

const { home, cfg, client, start, until: shows } = await onOwnHostd('dd-tdock-')

test("the TUI sends no copied dock.json; the human's own it does", async () => {
  const d = join(cfg, 'duckdock'),
    app = async () => (await client.call('local', 'settings.get', {})).app?.branchPrefix
  mkdirSync(d, { recursive: true })
  mkdirSync(join(home, 'cfg'), { recursive: true })
  writeFileSync(join(d, 'dock.json.copy'), '')
  writeFileSync(join(d, 'dock.json'), '{"branchPrefix":"copy/"}')
  await until(() => client.hosts()[0]?.connected, 10_000)
  start()
  await shows('its start', (s) => s.trim().length > 100)
  writeFileSync(join(d, 'dock.json'), '{"branchPrefix":"copy2/"}')
  await Bun.sleep(1500) // the file's watch, 250 ms
  expect(await app()).toBeUndefined()
  rmSync(join(d, 'dock.json.copy'))
  writeFileSync(join(d, 'dock.json'), '{"branchPrefix":"mine/"}')
  await until(async () => (await app()) === 'mine/' || null, 10_000)
}, 40_000)

test('the TUI follows the hosts file: a host that another process removes goes', async () => {
  const d = join(cfg, 'duckdock')
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'hosts'), 'box.invalid\n')
  start()
  await shows('the host', (s) => /│box\.invalid/.test(s))
  writeFileSync(join(d, 'hosts'), '')
  await shows('it gone', (s) => !/│box\.invalid/.test(s)) // its row: the notice of its ssh may stay
}, 40_000)

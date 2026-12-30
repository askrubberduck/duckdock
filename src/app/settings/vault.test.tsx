/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import { state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { VaultEntry } from '../../protocol.ts'
import { asGroupId } from '../../protocol/ids.ts'
import { all, label, settle } from '../factory/harness.tsx'
import { useVault } from './env-fields.tsx'
import { VaultPage } from './vault.tsx'

const G = asGroupId('00000000-0000-4000-8000-000000000000')
const GL = { main: G, groups: { [G]: { name: 'Main', env: {}, mcp: {}, at: 1 } } } // group.list

const e: VaultEntry = {
  id: 'v1',
  kind: 'file',
  name: '~/.netrc',
  sha256: 'a'.repeat(64),
  groups: [G],
  at: 1,
}

test("Vault: a member's own file in the way is shown, and replaced through its hub only on Replace, by the sha256 shown", async () => {
  const had = state.hosts
  const host = (name: string) => ({ name, connected: true, projects: [], workspaces: [], sessions: [] })
  state.hosts = [
    { ...host('box'), hub: ['vps'] },
    { ...host('vps'), member: { name: 'box', epoch: 1 } },
  ]
  const sent: unknown[][] = []
  const client = {
    call: async (host: string, m: string, p: unknown) => {
      if (m === 'vault.list') return { entries: [e] }
      if (m === 'vault.state')
        return {
          secrets: {},
          files: { '~/.netrc': { sha256: host === 'vps' ? 'b'.repeat(64) : '' } },
          owned: { secrets: [], files: [] },
        }
      if (m === 'group.list') return GL
      sent.push([host, m, p])
      return {}
    },
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = VaultPage({ client, vault: useVault(client), groupAt: () => G })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const find = (f: (x: ReactElement<any>) => boolean) => all(el).find(f)!
  await settle(r)
  await act(async () =>
    find((x) => x.type === 'button' && label(x) === t('vault.take', { host: 'vps' })).props.onClick(),
  )
  expect(sent).toEqual([['box', 'vault.take', { id: 'v1', host: 'vps', seen: 'b'.repeat(64) }]])
  // unmounted: a page left mounted reads the next file's hosts through this fake client
  r.renderer.destroy()
  state.hosts = had
})

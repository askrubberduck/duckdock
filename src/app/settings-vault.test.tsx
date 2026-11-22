/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { VaultEntry } from '../protocol.ts'
import { all, label } from './factory-harness.tsx'
import { VaultPage } from './settings-vault.tsx'

const e: VaultEntry = { id: 'v1', kind: 'secret', name: 'TOK', sha256: 'a'.repeat(64), hosts: 'all', at: 1 }

test("Vault: a host's own secret in the way is replaced from the vault only on Replace, marked the vault's", async () => {
  const had = state.hosts
  state.hosts = ['local', 'vps'].map((name) => ({ name, connected: true, projects: [], workspaces: [], sessions: [] }))
  const sent: unknown[][] = []
  const client = {
    call: async (host: string, m: string, p: unknown) => {
      if (m === 'vault.list') return { entries: [e] }
      if (m === 'vault.state')
        return {
          secrets: { TOK: host === 'vps' ? { sha256: 'b'.repeat(64) } : { sha256: '' } },
          files: {},
          owned: { secrets: [], files: [] },
        }
      if (m === 'vault.get') return { value: 'secret-value' }
      sent.push([host, m, p])
      return {}
    },
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = VaultPage({ client })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  const find = (f: (x: ReactElement<any>) => boolean) => all(el).find(f)!
  await settle()
  await act(async () =>
    find((x) => x.type === 'button' && label(x) === t('vault.take', { host: 'vps' })).props.onClick(),
  )
  expect(sent).toEqual([['vps', 'secret.set', { name: 'TOK', value: 'secret-value', from: 'vault', replace: true }]])
  state.hosts = had
})

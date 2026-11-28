import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { useEffect, useState } from 'react'

import { kitSource } from '../../client/kit-look.ts'
import { readSettings } from '../../client/scope.ts'
import type { Client } from '../../client/types.ts'
import type { Result, VaultEntry, VaultHostState } from '../../protocol.ts'

// The kits' source; '' while it is not known: its calls fail, saying so.
const src = () => kitSource() ?? ''

// /env while open: each connected host's variables (settings.get), the vault's entries (vault.list) and each connected host's state of them (vault.state), read
// again on a kits notification and after each action.
export function useVault({
  call,
  client,
  open,
  hosts,
}: {
  call: Client['call']
  client: Client
  open: boolean
  hosts: string[]
}) {
  const [v, setV] = useState<Result<'vault.list'>>()
  const [st, setSt] = useState<Record<string, VaultHostState>>({})
  const [env, setEnvs] = useState<Record<string, Record<string, string>>>({})
  const loadEnv = (h: string) =>
    readSettings(call, h).then(
      (r) => setEnvs((m) => ({ ...m, [h]: r.host.env ?? {} })),
      () => {},
    )
  const load = async () => {
    for (const h of hosts) void loadEnv(h)
    const x = await call(src(), 'vault.list', {}).catch(() => undefined)
    setV(x)
    for (const h of hosts)
      void call(h, 'vault.state', {
        secrets: (x?.entries ?? []).filter((e) => e.kind === 'secret').map((e) => e.name),
        files: (x?.entries ?? []).filter((e) => e.kind === 'file').map((e) => e.name),
      }).then(
        (r) => setSt((m) => ({ ...m, [h]: r })),
        () => {},
      )
  }
  useEffect(() => {
    if (!open) return
    void load()
    return client.on((u) => void (u.type === 'kits' && load()))
  }, [open, hosts.join()])
  return {
    env,
    setEnv: (h: string, key: string, value: string | null) =>
      call(h, 'settings.setHost', { patch: { env: { [key]: value } } }).then(() => loadEnv(h)),
    v,
    st,
    // NAME=value: a secret for every host.
    addSecret: (line: string) => {
      const i = line.indexOf('=')
      if (i < 1) return Promise.reject(new Error('NAME=value'))
      return call(src(), 'vault.set', {
        kind: 'secret',
        name: line.slice(0, i).trim(),
        value: line.slice(i + 1),
        hosts: 'all',
      }).then(load)
    },
    // ~/path < /local/file: a file of this machine's for every host, 0600.
    addFile: (line: string) => {
      const [to, from] = line.split('<').map((x) => x.trim())
      if (!to || !from) return Promise.reject(new Error('~/path < /local/file'))
      const data = readFileSync(resolve(from.replace(/^~(?=\/)/, process.env.HOME ?? '~'))).toString('base64')
      return call(src(), 'vault.set', { kind: 'file', name: to, value: data, mode: 0o600, hosts: 'all' }).then(load)
    },
    assign: (e: VaultEntry, hosts: 'all' | null) =>
      call(src(), 'vault.set', { kind: e.kind, name: e.name, hosts }).then(load),
    remove: (e: VaultEntry) => call(src(), 'vault.delete', { id: e.id }).then(load),
    take: async (e: VaultEntry, host: string) => {
      const { value } = await call(src(), 'vault.get', { id: e.id })
      if (e.kind === 'secret') await call(host, 'secret.set', { name: e.name, value, from: 'vault', replace: true })
      else
        await call(host, 'vault.put', {
          path: e.name,
          mode: e.mode ?? 0o600,
          data: value,
          over: st[host]?.files[e.name]?.sha256 ?? '',
        })
      await load()
    },
    keep: (e: VaultEntry, host: string) => {
      const x = e.kind === 'secret' ? st[host]?.secrets[e.name] : st[host]?.files[e.name]
      return call(host, 'vault.keep', { kind: e.kind, name: e.name, seen: x?.sha256 ?? '' }).then(load)
    },
  }
}

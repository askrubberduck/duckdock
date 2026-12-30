import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { useEffect, useState } from 'react'

import { kitSource } from '../../client/kits/look.ts'
import { useGroups, useHostGroups } from '../../client/kits/reads.ts'
import { takeFile } from '../../client/kits/sync.ts'
import { dockRead } from '../../client/prefs.ts'
import { readGroups, readHost, readKits } from '../../client/scope.ts'
import { envWrite, type HostEnv, hostEnv } from '../../client/settings/env-list.ts'
import { vaultLoad } from '../../client/settings/vault.ts'
import { state } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import type { GroupId, Result, VaultEntry, VaultHostState } from '../../protocol.ts'

// The kits' source; '' while it is not known: its calls fail, saying so.
const src = () => kitSource() ?? ''

// /env while open: the groups' shared variables (group.list), the vault's entries (vault.list), each connected host's state of them
// (vault.state), its own variables and the secrets it lacks (settings.get) and its secrets (secret.list); read again on
// a kits notification and after each action.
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
  const [err, setErr] = useState('')
  const [st, setSt] = useState<Record<string, VaultHostState>>({})
  const [views, setViews] = useState<Record<string, HostEnv>>({})
  const [secrets, setSecrets] = useState<Record<string, Result<'secret.list'>>>({})
  const [file, setFile] = useState(dockRead)
  const loadHost = (h: string) => {
    void hostEnv(call, h).then(
      (r) => setViews((m) => ({ ...m, [h]: r })),
      () => {},
    )
    void readKits(call, h).catch(() => {}) // its group (useHostGroups)
    void readHost(call, h, 'secrets').then(
      (r) => setSecrets((m) => ({ ...m, [h]: r })),
      () => {},
    )
  }
  const load = async () => {
    setFile(dockRead())
    for (const h of hosts) loadHost(h)
    if (src()) void readGroups(call, src()).catch(() => {})
    await vaultLoad(
      call,
      src(),
      () => hosts,
      (h, x) => setSt((m) => ({ ...m, [h]: x })),
    ).then(
      (x) => (setV(x), setErr('')),
      (e: Error) => setErr(e.message),
    )
  }
  useEffect(() => {
    if (!open) return
    void load()
    return client.on((u) => void (u.type === 'kits' && load()))
  }, [open, src(), hosts.join()])
  const seen = (e: VaultEntry, host: string) => st[host]?.files[e.name]?.sha256 ?? ''
  const w = envWrite(call)
  const groups = useGroups(src()),
    group = useHostGroups(src())
  const then =
    <A extends unknown[]>(f: (...a: A) => Promise<unknown>) =>
    (...a: A) =>
      f(...a).then(load)
  return {
    groups,
    group,
    copy: 'error' in file || !!file.copy,
    views,
    secrets,
    v,
    err,
    st,
    // a host's own: its variable, its secret (null: gone, the shared one acts)
    setEnv: (h: string, key: string, value: string | null) =>
      call(h, 'settings.setHost', { patch: { env: { [key]: value } } }).then(load),
    setOwnSecret: (h: string, name: string, value: string | null) =>
      (value === null ? call(h, 'secret.delete', { name }) : call(h, 'secret.set', { name, value })).then(load),
    write: {
      setVar: then(w.setVar),
      allChats: then(w.allChats),
      setSecret: (name: string, value: string) => w.setSecret(name, value).then(async (e) => (await load(), e)),
      removeSecret: then(w.removeSecret),
      send: then(w.send),
      setGroups: then(w.setGroups),
      dropCopy: then(w.dropCopy),
    },
    // ~/path < /local/file: a file of this machine's for main's hosts, 0600.
    addFile: (line: string) => {
      const [to, from] = line.split('<').map((x) => x.trim())
      if (!to || !from) return Promise.reject(new Error('~/path < /local/file'))
      const data = readFileSync(resolve(from.replace(/^~(?=\/)/, process.env.HOME ?? '~'))).toString('base64')
      return readGroups(call, src())
        .then((g) => call(src(), 'vault.set', { kind: 'file', name: to, value: data, mode: 0o600, groups: [g.main] }))
        .then(load)
    },
    assign: (e: VaultEntry, groups: GroupId[]) =>
      call(src(), 'vault.set', { kind: e.kind, name: e.name, groups }).then(load),
    remove: (e: VaultEntry) => call(src(), 'vault.delete', { id: e.id }).then(load),
    take: async (e: VaultEntry, host: string) => {
      const h = state.hosts.find((x) => x.name === host)
      if (!h) return
      await takeFile(call, src(), h, e, seen(e, host))
      await load()
    },
    keep: (e: VaultEntry, host: string) => call(host, 'vault.keep', { name: e.name, seen: seen(e, host) }).then(load),
  }
}

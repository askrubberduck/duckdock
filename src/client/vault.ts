import { t } from '../i18n/index.ts'
import type { Result, VaultEntry, VaultHostState } from '../protocol.ts'
import type { Client } from './types.ts'

// A host's state of the vault's entries (vault.state), asked by their kinds' names.
export const vaultState = (call: Client['call'], host: string, entries: readonly VaultEntry[]) =>
  call(host, 'vault.state', {
    secrets: entries.filter((e) => e.kind === 'secret').map((e) => e.name),
    files: entries.filter((e) => e.kind === 'file').map((e) => e.name),
  })

// The vault's entries on the kits' source, then each host's state of them (onState; a host that fails keeps its last).
// hosts: read when the list comes, so a host that connects meanwhile is asked too. Rejects when the source is
// unknown or does not answer: the caller shows the message and keeps what it has.
export const vaultLoad = (
  call: Client['call'],
  src: string,
  hosts: () => readonly string[],
  onState: (host: string, s: VaultHostState) => void,
): Promise<Result<'vault.list'>> =>
  (src ? call(src, 'vault.list', { groups: true }) : Promise.reject(new Error(t('kits.sourceUnknown')))).then((x) => {
    for (const h of hosts())
      void vaultState(call, h, x.entries).then(
        (r) => onState(h, r),
        () => {},
      )
    return x
  })

import type { VaultEntry } from '../protocol.ts'
import type { Client } from './types.ts'

// A host's state of the vault's entries (vault.state), asked by their kinds' names.
export const vaultState = (call: Client['call'], host: string, entries: readonly VaultEntry[]) =>
  call(host, 'vault.state', {
    secrets: entries.filter((e) => e.kind === 'secret').map((e) => e.name),
    files: entries.filter((e) => e.kind === 'file').map((e) => e.name),
  })

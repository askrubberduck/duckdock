/** @jsxImportSource react */
// What the Environment page (vault.tsx) and a host's tab of it (env.tsx) share: the vault's read and the two forms.
import { useEffect, useState } from 'react'

import { kitSource } from '../../client/kits/look.ts'
import { useGroups } from '../../client/kits/reads.ts'
import { readGroups } from '../../client/scope.ts'
import { vaultLoad } from '../../client/settings/vault.ts'
import { state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Result, VaultHostState } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { Seg } from '../ui/menu.tsx'

type Call = Pick<WsClient, 'call' | 'on'>

// The vault's entries on the kits' source and each connected host's state of them, read again on a kits notification.
export function useVault(client: Call) {
  const src = kitSource() ?? ''
  const [v, setV] = useState<Result<'vault.list'> | null>(null)
  const [err, setErr] = useState('')
  const [st, setSt] = useState<Record<string, VaultHostState>>({})
  const load = () => (
    src && void readGroups(client.call, src).catch(() => {}),
    vaultLoad(
      client.call,
      src,
      () => state.hosts.filter((h) => h.connected).map((h) => h.name),
      (h, x) => setSt((m) => ({ ...m, [h]: x })),
    ).then(
      (x) => (setV(x), setErr('')),
      (e: Error) => setErr(e.message),
    )
  )
  const groups = useGroups(src)
  const live = state.hosts.filter((h) => h.connected).map((h) => h.name)
  useEffect(() => void load(), [src, live.join()])
  useEffect(() => {
    const off = client.on((u) => void (u.type === 'kits' && load()))
    return () => void off()
  }, [src])
  return { src, v, err, st, load, groups }
}

// The one add form of a variable or a secret (Shared's, a host's tab's). vars: a variable may be added; secrets: a secret
// may be (its writer answers). has: the name is there of that kind, so the form replaces it. add: true once saved, which
// clears the form.
export function EnvAdd({
  vars = true,
  secrets = true,
  has,
  busy,
  add,
}: {
  vars?: boolean
  secrets?: boolean
  has?: (kind: 'var' | 'secret', name: string) => boolean
  busy: boolean
  add: (kind: 'var' | 'secret', name: string, value: string) => Promise<boolean>
}) {
  const [kind, setKind] = useState<'var' | 'secret'>(vars ? 'var' : 'secret')
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  return (
    <div className="hrow gap-2">
      <Seg
        name="env-kind"
        value={kind}
        onChange={setKind}
        options={[
          { value: 'var', label: t('env.kindVar'), disabled: !vars },
          { value: 'secret', label: t('env.kindSecret') },
        ]}
      />
      <input
        className="input mono grow"
        value={name}
        placeholder={t('vault.namePh')}
        aria-label={t('env.col.name')}
        spellCheck={false}
        onChange={(e) => setName(e.target.value)}
      />
      <input
        className="input grow"
        type={kind === 'secret' ? 'password' : 'text'}
        autoComplete={kind === 'secret' ? 'new-password' : 'off'}
        value={value}
        placeholder={t('vault.value')}
        aria-label={t('env.col.value')}
        onChange={(e) => setValue(e.target.value)}
      />
      <button
        className="btn solid"
        disabled={!name.trim() || (kind === 'secret' && (!value || !secrets)) || busy}
        onClick={() => void add(kind, name.trim(), value).then((ok) => ok && (setName(''), setValue('')))}
      >
        {has?.(kind, name.trim()) ? t('settings.secrets.replace') : t('vault.addGo')}
      </button>
    </div>
  )
}

// A secret's new value, never shown (Shared's Replace, a host's own). save: true once saved, which clears the form.
export function SecretValue({
  name,
  busy,
  label,
  save,
}: {
  name: string
  busy: boolean
  label: string
  save: (value: string) => Promise<boolean>
}) {
  const [value, setValue] = useState('')
  return (
    <form
      className="hrow gap-2"
      onSubmit={(e) => (e.preventDefault(), void save(value).then((ok) => ok && setValue('')))}
    >
      <input
        className="input grow"
        type="password"
        autoComplete="new-password"
        aria-label={`${t('settings.secrets.newValue')}: ${name}`}
        placeholder={t('settings.secrets.newValue')}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        required
      />
      <button
        className="btn solid"
        disabled={busy}
      >
        {label}
      </button>
    </form>
  )
}

/** @jsxImportSource react */
// Settings › Vault: secrets and files on the kits' source (vault.list) for the hosts each names, and each connected
// host's state of them (vault.state). A host's own secret or file in the way is the human's call: take the vault's
// (secret.set or vault.put with replace) or keep the host's (vault.keep, by the sha256 shown). kit-sync puts the rest.
import { Fragment, useEffect, useRef, useState } from 'react'

import { kitSource, vaultLook, vaultRole, vaultRow, vaultWord } from '../client/kit-look.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { type KitHosts, type Result, VAULT_FILE, type VaultEntry, type VaultHostState } from '../protocol.ts'
import { Err, Sec, useSave, type WsClient } from './settings-kit.tsx'
import { List, ListRow, ListStatus } from './ui/list.tsx'
import { Seg } from './ui/menu.tsx'
import { ConfirmDialog, Empty } from './ui/ui.tsx'

export function VaultPage({ client, readOnly }: { client: Pick<WsClient, 'call' | 'on'>; readOnly?: boolean }) {
  const src = kitSource() ?? ''
  const [v, setV] = useState<Result<'vault.list'> | null>(null)
  const [err, setErr] = useState('')
  const [st, setSt] = useState<Record<string, VaultHostState>>({})
  const [open, setOpen] = useState<string | null>(null)
  const [kind, setKind] = useState<'secret' | 'file'>('secret')
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [mode, setMode] = useState<0o600 | 0o644>(0o600)
  const [hosts, setHosts] = useState<'all' | 'none'>('all')
  const [file, setFile] = useState<{ name: string; data: string; size: number } | null>(null)
  const [drop, setDrop] = useState<VaultEntry | null>(null)
  const pick = useRef<HTMLInputElement>(null)
  const s = useSave()
  const load = () =>
    (src ? client.call(src, 'vault.list', {}) : Promise.reject(new Error(t('kits.sourceUnknown')))).then(
      (x) => (setV(x), setErr(''), loadHosts(x.entries)),
      (e: Error) => setErr(e.message),
    )
  const loadHosts = (es: VaultEntry[]) =>
    state.hosts
      .filter((h) => h.connected)
      .forEach(
        (h) =>
          void client
            .call(h.name, 'vault.state', {
              secrets: es.filter((e) => e.kind === 'secret').map((e) => e.name),
              files: es.filter((e) => e.kind === 'file').map((e) => e.name),
            })
            .then(
              (x) => setSt((m) => ({ ...m, [h.name]: x })),
              () => {},
            ),
      )
  const live = state.hosts.filter((h) => h.connected).map((h) => h.name)
  useEffect(() => void load(), [src, live.join()])
  useEffect(() => {
    const off = client.on((u) => void (u.type === 'kits' && load()))
    return () => void off()
  }, [src])

  const add = () =>
    s.go(async () => {
      const value_ = kind === 'secret' ? value : file!.data
      await client.call(src, 'vault.set', {
        kind,
        name: name.trim(),
        value: value_,
        ...(kind === 'file' && { mode }),
        hosts: hosts === 'all' ? 'all' : null,
      })
      setName('')
      setValue('')
      setFile(null)
      await load()
    })
  const assign = (e: VaultEntry, h: KitHosts | null) =>
    s.go(() => client.call(src, 'vault.set', { kind: e.kind, name: e.name, hosts: h }).then(load))
  const take = (e: VaultEntry, host: string) =>
    s.go(async () => {
      const { value } = await client.call(src, 'vault.get', { id: e.id })
      if (e.kind === 'secret')
        await client.call(host, 'secret.set', { name: e.name, value, from: 'vault', replace: true })
      else
        await client.call(host, 'vault.put', {
          path: e.name,
          mode: e.mode ?? 0o600,
          data: value,
          over: st[host]?.files[e.name]?.sha256 ?? '',
        })
      await load()
    })
  const keep = (e: VaultEntry, host: string) =>
    s.go(() => {
      const x = e.kind === 'secret' ? st[host]?.secrets[e.name] : st[host]?.files[e.name]
      return client.call(host, 'vault.keep', { kind: e.kind, name: e.name, seen: x?.sha256 ?? '' }).then(load)
    })

  return (
    <>
      <Sec
        id="vault-about"
        title={
          <>
            {t('settings.page.vault')} <span className="badge">{t('settings.experimental')}</span>
          </>
        }
      >
        <p className="dim">{t('vault.intro')}</p>
        <section className="card row">
          <header>
            <b>{src === 'local' ? t('kits.sourceLocal') : t('kits.sourceHub', { host: src || '…' })}</b>
            <span className="dim">{t('vault.sourceHint')}</span>
          </header>
        </section>
        <div className="banner warn">{t('vault.plain', { host: src || '…' })}</div>
      </Sec>
      <Err e={err} />
      <Sec
        id="vault"
        title={t('vault.entries')}
      >
        <Err e={s.err} />
        {v && !v.entries.length && <Empty>{t('vault.none')}</Empty>}
        {!!v?.entries.length && (
          <List
            label={t('vault.entries')}
            className="kit-hosts"
            cols="minmax(160px, 1.4fr) minmax(150px, 1.2fr) 100px"
            act="110px"
            head={[t('vault.col.entry'), t('kits.col.state'), t('kits.col.hosts')]}
            open={open ?? undefined}
            setOpen={(x) => setOpen(x ?? null)}
          >
            {v.entries.map((e) => {
              const looks = state.hosts.map((h) => ({ h, host: h.name, l: vaultLook(e, h, st[h.name]) }))
              const row = vaultRow(e, looks)
              return (
                <ListRow
                  key={e.id}
                  id={e.id}
                  name={e.name}
                  off={e.hosts === null}
                  cells={[
                    <span key="name">
                      <span className="mono">{e.name}</span>{' '}
                      <span className="badge">
                        {e.kind === 'secret'
                          ? t('vault.secret')
                          : t('vault.file', { mode: (e.mode ?? 0o600).toString(8).padStart(4, '0') })}
                      </span>
                    </span>,
                    <ListStatus
                      key="st"
                      role={row.role}
                      word={row.word}
                      hollow={row.state === 'nowhere'}
                    />,
                    <span key="hosts">{e.hosts === null ? '—' : t('kits.all')}</span>,
                  ]}
                  action={
                    !readOnly && row.state === 'conflict' ? (
                      <button
                        className="sm"
                        onClick={() => setOpen(e.id)}
                      >
                        {t('kits.resolveRow')}
                      </button>
                    ) : undefined
                  }
                  body={
                    <>
                      <div className="ls-acts">
                        <b>{t('kits.col.hosts')}</b>
                        <Seg
                          name={`vault-hosts-${e.id}`}
                          value={e.hosts === null ? 'none' : 'all'}
                          onChange={(x) => !readOnly && void assign(e, x === 'all' ? 'all' : null)}
                          options={[
                            { value: 'all', label: t('kits.all'), disabled: readOnly },
                            { value: 'none', label: t('kits.nowhere'), disabled: readOnly },
                          ]}
                        />
                      </div>
                      <dl className="ls-facts">
                        {looks
                          .filter((x) => x.l.k !== 'none')
                          .map(({ h, l }) => (
                            <Fragment key={h.name}>
                              <dt className="mono">{h.name}</dt>
                              <dd data-host={h.name}>
                                <span className={`badge ${vaultRole(l)}`}>{vaultWord(l)}</span>
                                {!readOnly && l.k === 'conflict' && (
                                  <span data-conflict={`${e.name}@${h.name}`}>
                                    {' '}
                                    <span className="small">{t('vault.own', { host: h.name, name: e.name })}</span>{' '}
                                    <button
                                      className="sm"
                                      onClick={() => void keep(e, h.name)}
                                    >
                                      {t('vault.keep', { host: h.name })}
                                    </button>{' '}
                                    <button
                                      className="sm primary"
                                      onClick={() => void take(e, h.name)}
                                    >
                                      {t('vault.take', { host: h.name })}
                                    </button>
                                  </span>
                                )}
                              </dd>
                            </Fragment>
                          ))}
                      </dl>
                      {!readOnly && (
                        <div className="ls-acts">
                          <span className="grow" />
                          <button
                            className="danger"
                            onClick={() => setDrop(e)}
                          >
                            {t('vault.deleteGo')}
                          </button>
                        </div>
                      )}
                    </>
                  }
                />
              )
            })}
          </List>
        )}
      </Sec>
      {!readOnly && (
        <Sec
          id="vault-add"
          title={t('vault.add')}
          head={
            <>
              <span className="grow" />
              <Seg
                name="vault-kind"
                value={kind}
                onChange={setKind}
                options={[
                  { value: 'secret', label: t('vault.secret') },
                  { value: 'file', label: t('vault.fileKind') },
                ]}
              />
            </>
          }
        >
          <div className="secret-add">
            {kind === 'file' && (
              <>
                <button onClick={() => pick.current?.click()}>{t('vault.pick')}</button>
                <input
                  ref={pick}
                  type="file"
                  hidden
                  aria-label={t('vault.pick')}
                  onChange={async (ev) => {
                    const f = ev.target.files?.[0]
                    ev.target.value = ''
                    if (!f) return
                    if (f.size > VAULT_FILE) return void s.go(() => Promise.reject(new Error(t('vault.tooBig'))))
                    setFile({ name: f.name, size: f.size, data: new Uint8Array(await f.arrayBuffer()).toBase64() })
                    if (!name) setName(`~/${f.name}`)
                  }}
                />
                {file && <span className="mono dim">{`${file.name} · ${file.size} B`}</span>}
              </>
            )}
            <input
              className="mono"
              value={name}
              placeholder={kind === 'secret' ? t('vault.namePh') : '~/.netrc'}
              aria-label={kind === 'secret' ? t('vault.name') : t('vault.path')}
              onChange={(ev) => setName(ev.target.value)}
            />
            {kind === 'secret' ? (
              <input
                type="password"
                value={value}
                placeholder={t('vault.value')}
                aria-label={t('vault.value')}
                onChange={(ev) => setValue(ev.target.value)}
              />
            ) : (
              <Seg
                name="vault-mode"
                value={mode === 0o600 ? '600' : '644'}
                onChange={(x) => setMode(x === '600' ? 0o600 : 0o644)}
                options={[
                  { value: '600', label: '0600' },
                  { value: '644', label: '0644' },
                ]}
              />
            )}
            <Seg
              name="vault-to"
              value={hosts}
              onChange={setHosts}
              options={[
                { value: 'all', label: t('vault.toAll') },
                { value: 'none', label: t('kits.nowhere') },
              ]}
            />
            <button
              className="primary"
              disabled={!name.trim() || (kind === 'secret' ? !value : !file)}
              onClick={() => void add()}
            >
              {t('vault.addGo')}
            </button>
          </div>
          <p className="dim small">{kind === 'secret' ? t('vault.secretHint') : t('vault.fileHint')}</p>
        </Sec>
      )}
      <p className="dim small">{t('vault.logins')}</p>
      {drop && (
        <ConfirmDialog
          text={t('vault.deleteAsk', { name: drop.name })}
          label={t('vault.delete')}
          close={() => setDrop(null)}
          act={() => s.go(() => client.call(src, 'vault.delete', { id: drop.id }).then(load))}
        />
      )}
    </>
  )
}

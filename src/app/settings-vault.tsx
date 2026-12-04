/** @jsxImportSource react */
// Settings › Environment: the shared list (All hosts: dock.env's variables, the vault's secrets) with each one's state on
// every host, the hosts' own values under it (HostRows), and the vault's files last (the vault lab). The rules of the
// list are client/env-list.ts'; the vault's files keep theirs: a host's own file in the way is the human's call, take
// the vault's (takeFile) or keep the host's (vault.keep), by the sha256 shown.
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react'

import { canDropCopy, envCan, envList, envWrite, type EnvRow, type HostEnv, hostSum } from '../client/env-list.ts'
import { kitSource, vaultLook, vaultRole, vaultRow, vaultWord } from '../client/kit-look.ts'
import { takeFile } from '../client/kit-sync.ts'
import { readSettings } from '../client/scope.ts'
import { state } from '../client/store.ts'
import type { Client, HostState } from '../client/types.ts'
import { locale, t } from '../i18n/index.ts'
import {
  type DockSettings,
  type KitHosts,
  type Result,
  VAULT_FILE,
  type VaultEntry,
  type VaultHostState,
} from '../protocol.ts'
import { EnvPage, HostWarning } from './settings-host.tsx'
import { Err, HostRows, Sec, useSave, type WsClient } from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { List, ListRow, ListStatus } from './ui/list.tsx'
import { Seg } from './ui/menu.tsx'
import { ConfirmDialog, Empty, Switch } from './ui/ui.tsx'

type Call = Pick<WsClient, 'call' | 'on'>

// The vault's entries on the kits' source and each connected host's state of them, read again on a kits notification.
export function useVault(client: Call) {
  const src = kitSource() ?? ''
  const [v, setV] = useState<Result<'vault.list'> | null>(null)
  const [err, setErr] = useState('')
  const [st, setSt] = useState<Record<string, VaultHostState>>({})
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
  return { src, v, err, st, load }
}

// The whole page. dock: dock.json's layer (none on a paired device: the hosts' copies of it); saveDock: none where it
// may not change (a paired device, a moved panel's copy); copy: a moved panel's copy, all of the shared list read-only.
export function EnvAll({
  client,
  dock,
  saveDock,
  copy,
  files,
  open,
  setOpen,
  guard,
}: {
  client: WsClient
  dock: DockSettings | undefined
  saveDock: ((patch: unknown) => Promise<unknown>) | undefined
  copy: boolean
  files: boolean
  open: string | null
  setOpen: (host: string | null) => void
  guard: (go: () => void) => void
}) {
  const vault = useVault(client)
  const [views, setViews] = useState<Record<string, HostEnv>>({})
  const live = state.hosts.filter((h) => h.connected).map((h) => h.name)
  const loadViews = () =>
    live.forEach(
      (host) =>
        void readSettings(client.call, host).then(
          (x) => setViews((m) => ({ ...m, [host]: { env: x.host.env, app: x.app?.env, missing: x.sharedMissing } })),
          () => {},
        ),
    )
  useEffect(loadViews, [live.join(), JSON.stringify(dock?.env)])
  // a paired device has no dock.json: the shared variables as the first host that answered has them
  const env = dock?.env ?? Object.values(views).find((x) => x.app)?.app ?? {}
  const rows = envList({ entries: vault.v?.entries ?? [], env, hosts: state.hosts, st: vault.st, views })
  const reload = () => (void vault.load(), loadViews())
  return (
    <>
      <Shared
        client={client}
        rows={rows}
        src={vault.src}
        err={vault.err}
        saveDock={saveDock}
        copy={copy}
        reload={reload}
      />
      <HostRows
        hosts={state.hosts}
        open={open}
        setOpen={setOpen}
        guard={guard}
        summary={(h) => hostSum(rows, h.name)}
        render={(o) => (
          <>
            <HostWarning
              client={client}
              h={o}
            />
            <EnvPage
              key={o.name}
              client={client}
              h={o}
              shared={rows.filter((r) => !(r.kind === 'secret' && r.held))} // a held one is on no host
              changed={reload}
            />
          </>
        )}
      />
      {files && (
        <fieldset
          className="host-page"
          disabled={copy}
        >
          <VaultPage
            client={client}
            vault={vault}
          />
        </fieldset>
      )}
    </>
  )
}

// All hosts: a row a name, its state on each host in its body.
function Shared({
  client,
  rows,
  src,
  err,
  saveDock,
  copy,
  reload,
}: {
  client: Client
  rows: EnvRow[]
  src: string
  err: string
  saveDock: ((patch: unknown) => Promise<unknown>) | undefined
  copy: boolean
  reload: () => void
}) {
  const can = envCan({ copy, remote: isRemote })
  const w = envWrite(client.call, saveDock ?? (() => Promise.reject(new Error(t('settings.dockCopy')))))
  const s = useSave()
  const [open, setOpen] = useState<string | null>(null)
  const [kind, setKind] = useState<'var' | 'secret'>(can.vars ? 'var' : 'secret')
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [edit, setEdit] = useState<string | null>(null) // the secret whose new value is typed in its body
  const [ask, setAsk] = useState<{ text: string; act: () => Promise<unknown> } | null>(null)
  const go = (p: () => Promise<unknown>) => s.go(p).then((ok) => (reload(), ok))
  const srcUp = state.hosts.some((h) => h.name === src && h.connected)
  const down = !!src && !srcUp && state.hosts.some((h) => h.member?.name === src)
  const [held, setHeld] = useState<string | null>(null) // a held one's new value: saved, still not sent
  const add = () => {
    const n = name.trim(),
      was = kind === 'secret' && rows.some((r) => r.kind === 'secret' && r.name === n && r.held)
    return go(() => (kind === 'var' ? w.setVar(n, value) : w.setSecret(n, value))).then(
      (ok) => ok && (setName(''), setValue(''), setHeld(was ? n : null)),
    )
  }
  const host = (n: string) => state.hosts.find((h) => h.name === n)!
  return (
    <>
      {isRemote && <div className="banner warn">{t('env.phone')}</div>}
      {down && <div className="banner warn">{t('env.sourceDown', { host: src })}</div>}
      <fieldset
        className="host-page"
        disabled={copy}
      >
        <Sec
          id="all"
          title={t('settings.allHosts')}
        >
          <p className="dim">{t('env.intro')}</p>
          <Err e={err || s.err} />
          {held && (
            <div className="banner warn">
              {t('env.heldSaved', { name: held })}{' '}
              <button
                className="sm"
                disabled={!srcUp || !can.vars}
                onClick={() => void go(() => w.send(held)).then((ok) => ok && setHeld(null))}
              >
                {t('vault.toAll')}
              </button>
            </div>
          )}
          {!!rows.length && (
            <List
              label={t('settings.allHosts')}
              className="kit-hosts"
              // a phone's: three columns, the value or the badge in the name's cell (the mockup's E)
              cols={
                isRemote
                  ? 'minmax(0, 1.3fr) minmax(0, 1fr) 44px'
                  : 'minmax(150px, 1.2fr) minmax(150px, 1.4fr) minmax(130px, 1fr) 96px'
              }
              head={
                isRemote ? undefined : [t('env.col.name'), t('env.col.value'), t('kits.col.state'), t('env.allChats')]
              }
              open={open ?? undefined}
              setOpen={(x) => setOpen(x ?? null)}
            >
              {rows.map((r) => (
                <ListRow
                  key={`${r.kind}/${r.name}`}
                  id={`${r.kind}/${r.name}`}
                  name={r.name}
                  cells={[
                    ...((v: ReactNode) =>
                      isRemote
                        ? [
                            <span
                              key="n"
                              className="trunc"
                            >
                              <span className="mono">{r.name}</span> {v}
                            </span>,
                          ]
                        : [
                            <span
                              key="n"
                              className="mono"
                            >
                              {r.name}
                            </span>,
                            <span
                              key="v"
                              className="trunc"
                            >
                              {v}
                            </span>,
                          ])(
                      r.kind === 'secret' ? (
                        <>
                          <span className="badge">{t('vault.secret')}</span>
                          <span className="dim small">
                            {` ${r.agent ? t('env.agentKey', { agent: r.agent }) : t('settings.secrets.updated', { date: new Date(r.e.at).toLocaleDateString(locale()) })}`}
                          </span>
                        </>
                      ) : (
                        <span className="mono">{r.value}</span>
                      ),
                    ),
                    <ListStatus
                      key="st"
                      role={r.role}
                      word={r.word}
                    />,
                    r.kind === 'secret' ? (
                      <Switch
                        key="all"
                        aria-label={`${t('env.allChats')}: ${r.name}`}
                        checked={r.allChats}
                        // taken: dock.env has a variable of its own by the name, which it would replace
                        disabled={!can.vars || s.busy || !!r.taken || !!r.held}
                        title={r.taken ? t('env.allChatsHint') : undefined}
                        onChange={(e) => void go(() => w.allChats(r.name, e.target.checked))}
                      />
                    ) : (
                      <span
                        key="all"
                        className="dim"
                      >
                        —
                      </span>
                    ),
                  ]}
                  body={
                    <>
                      <dl className="ls-facts">
                        {r.looks
                          .filter((x) => x.l.k !== 'none')
                          .map(({ host: hn, l, lacks }) => (
                            <Fragment key={hn}>
                              <dt className="mono">{hn}</dt>
                              <dd data-host={hn}>
                                <span className={`badge ${vaultRole(l)}`}>{vaultWord(l)}</span>
                                {l.k === 'missing' && (
                                  <span className="small dim">
                                    {' '}
                                    {t('settings.repo.secretMissing', {
                                      names: (lacks ?? []).join(', '),
                                      vars: r.name,
                                      host: hn,
                                    })}
                                  </span>
                                )}
                                {r.kind === 'secret' && canDropCopy(host(hn), l, state.hosts) && (
                                  <>
                                    {' '}
                                    <button
                                      className="sm"
                                      onClick={() =>
                                        setAsk({
                                          text: t('env.dropCopyAsk', { name: r.name, host: hn }),
                                          act: () => go(() => w.dropCopy(hn, r.name)),
                                        })
                                      }
                                    >
                                      {t('env.dropCopy', { host: hn })}
                                    </button>
                                  </>
                                )}
                              </dd>
                            </Fragment>
                          ))}
                      </dl>
                      {r.kind === 'secret' && edit === r.name ? (
                        <form
                          className="secret-add"
                          onSubmit={(e) => {
                            e.preventDefault()
                            void go(() => w.setSecret(r.name, value)).then((ok) => ok && (setEdit(null), setValue('')))
                          }}
                        >
                          <input
                            type="password"
                            autoComplete="new-password"
                            aria-label={t('settings.secrets.newValue')}
                            placeholder={t('settings.secrets.newValue')}
                            value={value}
                            onChange={(e) => setValue(e.target.value)}
                            required
                          />
                          <button
                            className="primary"
                            disabled={s.busy}
                          >
                            {t('settings.secrets.replace')}
                          </button>
                        </form>
                      ) : (
                        <div className="ls-acts">
                          <span className="dim small grow">{r.kind === 'secret' && t('env.allChatsHint')}</span>
                          {r.kind === 'secret' && r.held && can.vars && (
                            <button
                              disabled={!srcUp}
                              onClick={() => void go(() => w.send(r.name))}
                            >
                              {t('vault.toAll')}
                            </button>
                          )}
                          {r.kind === 'secret' && !r.held && can.secrets && (
                            <button
                              disabled={!srcUp}
                              onClick={() => (setEdit(r.name), setValue(''))}
                            >
                              {t('settings.secrets.replace')}
                            </button>
                          )}
                          {can.remove && (
                            <button
                              className="danger"
                              disabled={r.kind === 'secret' && !srcUp}
                              onClick={() =>
                                setAsk({
                                  text:
                                    r.kind === 'secret'
                                      ? t('confirm.removeSecret', { name: r.name })
                                      : t('tui.env.removeAsk', { name: r.name, host: t('settings.allHosts') }),
                                  act: () =>
                                    go(() =>
                                      r.kind === 'secret' ? w.removeSecret(r, can.vars) : w.setVar(r.name, null),
                                    ),
                                })
                              }
                            >
                              {t('vault.deleteGo')}
                            </button>
                          )}
                        </div>
                      )}
                    </>
                  }
                />
              ))}
            </List>
          )}
          {can.secrets && (
            <div className="secret-add">
              <Seg
                name="env-kind"
                value={kind}
                onChange={setKind}
                options={[
                  { value: 'var', label: t('env.kindVar'), disabled: !can.vars },
                  { value: 'secret', label: t('env.kindSecret') },
                ]}
              />
              <input
                className="mono"
                value={name}
                placeholder={t('vault.namePh')}
                aria-label={t('env.col.name')}
                spellCheck={false}
                onChange={(e) => setName(e.target.value)}
              />
              <input
                type={kind === 'secret' ? 'password' : 'text'}
                autoComplete={kind === 'secret' ? 'new-password' : 'off'}
                value={value}
                placeholder={t('vault.value')}
                aria-label={t('env.col.value')}
                onChange={(e) => setValue(e.target.value)}
              />
              <button
                className="primary"
                disabled={!name.trim() || (kind === 'secret' && (!value || !srcUp)) || s.busy}
                onClick={() => void add()}
              >
                {t('vault.addGo')}
              </button>
            </div>
          )}
          <p className="dim small">{t('vault.secretHint')}</p>
        </Sec>
      </fieldset>
      {ask && (
        <ConfirmDialog
          text={ask.text}
          close={() => setAsk(null)}
          act={ask.act}
        />
      )}
    </>
  )
}

// Files: the vault's files for the hosts each names, under the vault lab.
export function VaultPage({ client, vault }: { client: Call; vault: ReturnType<typeof useVault> }) {
  const { src, v, st, load } = vault
  const [open, setOpen] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [mode, setMode] = useState<0o600 | 0o644>(0o600)
  const [hosts, setHosts] = useState<'all' | 'none'>('all')
  const [file, setFile] = useState<{ name: string; data: string; size: number } | null>(null)
  const [drop, setDrop] = useState<VaultEntry | null>(null)
  const pick = useRef<HTMLInputElement>(null)
  const s = useSave()
  const entries = (v?.entries ?? []).filter((e) => e.kind === 'file')
  const add = () =>
    s.go(async () => {
      await client.call(src, 'vault.set', {
        kind: 'file',
        name: name.trim(),
        value: file!.data,
        mode,
        hosts: hosts === 'all' ? 'all' : null,
      })
      setName('')
      setFile(null)
      await load()
    })
  const assign = (e: VaultEntry, h: KitHosts | null) =>
    s.go(() => client.call(src, 'vault.set', { kind: e.kind, name: e.name, hosts: h }).then(load))
  const seen = (e: VaultEntry, host: string) => st[host]?.files[e.name]?.sha256 ?? ''
  const take = (e: VaultEntry, h: HostState) => s.go(() => takeFile(client.call, src, h, e, seen(e, h.name)).then(load))
  const keep = (e: VaultEntry, host: string) =>
    s.go(() => client.call(host, 'vault.keep', { name: e.name, seen: seen(e, host) }).then(load))
  const title: ReactNode = (
    <>
      {t('vault.files')} <span className="badge">{t('settings.experimental')}</span>
    </>
  )
  return (
    <Sec
      id="vault"
      title={title}
    >
      <div className="banner warn">{t('vault.plain', { host: src || '…' })}</div>
      <Err e={s.err} />
      {v && !entries.length && <Empty>{t('vault.none')}</Empty>}
      {!!entries.length && (
        <List
          label={t('vault.files')}
          className="kit-hosts"
          cols="minmax(160px, 1.4fr) minmax(152px, 1.2fr) 100px"
          act="112px"
          head={[t('vault.col.entry'), t('kits.col.state'), t('kits.col.hosts')]}
          open={open ?? undefined}
          setOpen={(x) => setOpen(x ?? null)}
        >
          {entries.map((e) => {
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
                      {t('vault.file', { mode: (e.mode ?? 0o600).toString(8).padStart(4, '0') })}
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
                  row.state === 'conflict' ? (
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
                        onChange={(x) => void assign(e, x === 'all' ? 'all' : null)}
                        options={[
                          { value: 'all', label: t('kits.all') },
                          { value: 'none', label: t('kits.nowhere') },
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
                              {l.k === 'conflict' && (
                                <span data-conflict={`${e.name}@${h.name}`}>
                                  {' '}
                                  <span className="small">{t('vault.own', { host: h.name, name: e.name })}</span>{' '}
                                  <button
                                    className="sm"
                                    onClick={() => void keep(e, h.name)}
                                  >
                                    {t('vault.keep', { host: h.name })}
                                  </button>{' '}
                                  {!isRemote && ( // not a paired device's (REMOTE_DENIED)
                                    <button
                                      className="sm primary"
                                      onClick={() => void take(e, h)}
                                    >
                                      {t('vault.take', { host: h.name })}
                                    </button>
                                  )}
                                </span>
                              )}
                            </dd>
                          </Fragment>
                        ))}
                    </dl>
                    <div className="ls-acts">
                      <span className="grow" />
                      <button
                        className="danger"
                        onClick={() => setDrop(e)}
                      >
                        {t('vault.deleteGo')}
                      </button>
                    </div>
                  </>
                }
              />
            )
          })}
        </List>
      )}
      <div className="secret-add">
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
        <input
          className="mono"
          value={name}
          placeholder="~/.netrc"
          aria-label={t('vault.path')}
          onChange={(ev) => setName(ev.target.value)}
        />
        <Seg
          name="vault-mode"
          value={mode === 0o600 ? '600' : '644'}
          onChange={(x) => setMode(x === '600' ? 0o600 : 0o644)}
          options={[
            { value: '600', label: '0600' },
            { value: '644', label: '0644' },
          ]}
        />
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
          disabled={!name.trim() || !file}
          onClick={() => void add()}
        >
          {t('vault.addGo')}
        </button>
      </div>
      <p className="dim small">{t('vault.fileHint')}</p>
      {drop && (
        <ConfirmDialog
          text={t('vault.deleteAsk', { name: drop.name })}
          label={t('vault.delete')}
          close={() => setDrop(null)}
          act={() => s.go(() => client.call(src, 'vault.delete', { id: drop.id }).then(load))}
        />
      )}
    </Sec>
  )
}

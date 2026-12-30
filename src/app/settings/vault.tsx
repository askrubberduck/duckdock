/** @jsxImportSource react */
// Settings › Environment, in the design's three tabs: the shared list (the groups' variables, the vault's secrets) with
// each one's sync on its hosts; the vault's files; a host's effective values. The rules of the list are client/settings/env-list.ts'; the vault's files keep theirs: a host's own file in the way is the human's call, take
// the vault's (takeFile) or keep the host's (vault.keep), by the sha256 shown.
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react'

import {
  groupList,
  groupName,
  groupsWord,
  kitSource,
  flip,
  vaultLook,
  vaultRole,
  vaultRow,
  vaultWord,
} from '../../client/kits/look.ts'
import { useGroups, useHostGroups } from '../../client/kits/reads.ts'
import { takeFile } from '../../client/kits/sync.ts'
import { dateText } from '../../client/look.ts'
import { readGroups, readKits } from '../../client/scope.ts'
import {
  canDropCopy,
  envCan,
  envList,
  envWrite,
  type EnvRow,
  type HostEnv,
  hostEnv,
  rowCan,
  sourceDown,
} from '../../client/settings/env-list.ts'
import { vaultLoad } from '../../client/settings/vault.ts'
import { state } from '../../client/store.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import {
  type GroupId,
  type HostGroups,
  type Result,
  VAULT_FILE,
  type VaultEntry,
  type VaultHostState,
} from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { isRemote } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { List, ListRow, ListStatus, StatusDot } from '../ui/list.tsx'
import { Select, Seg, Toggles } from '../ui/menu.tsx'
import { ConfirmDialog, Empty, Switch, Tab, Tabs } from '../ui/ui.tsx'
import { EnvTab } from './env.tsx'
import { Err, Sec, useSave } from './kit.tsx'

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

// The whole page: the shared list, the vault's files, a host's effective values (its tab Environment's). copy: a moved
// panel's copy, all of the shared list read-only.
export function EnvAll({
  client,
  copy,
  initSub,
}: {
  client: WsClient
  copy: boolean
  initSub?: 'vars' | 'files' | 'eff'
}) {
  const vault = useVault(client)
  const [views, setViews] = useState<Record<string, HostEnv>>({})
  const live = state.hosts.filter((h) => h.connected).map((h) => h.name)
  // each host's view, and its kit.status for its group (useHostGroups)
  const loadViews = () =>
    live.forEach((host) => {
      void hostEnv(client.call, host).then(
        (x) => setViews((m) => ({ ...m, [host]: x })),
        () => {},
      )
      void readKits(client.call, host).catch(() => {})
    })
  const group = useHostGroups(vault.src)
  useEffect(loadViews, [live.join(), JSON.stringify(vault.groups)])
  const rows = envList({
    entries: vault.v?.entries ?? [],
    groups: vault.groups,
    group,
    hosts: state.hosts,
    st: vault.st,
    views,
  })
  const reload = () => (void vault.load(), loadViews())
  const [sub, setSub] = useState<'vars' | 'files' | 'eff'>(initSub ?? 'vars')
  useEffect(() => void (initSub && setSub(initSub)), [initSub])
  const [adding, setAdding] = useState(false)
  // the list emptied: its own add form shows, so the head's one closes
  useEffect(() => void (rows.length || setAdding(false)), [rows.length])
  const [eff, setEff] = useState(() => state.hosts.find((h) => h.connected)?.name ?? state.hosts[0]?.name ?? '')
  const effH = state.hosts.find((h) => h.name === eff) ?? state.hosts[0]
  const files_ = (vault.v?.entries ?? []).filter((e) => e.kind === 'file')
  const conflicts = files_.filter(
    (e) =>
      vaultRow(
        e,
        state.hosts.map((h) => ({ host: h.name, l: vaultLook(e, h, vault.st[h.name], group[h.name]) })),
      ).state === 'conflict',
  ).length
  const can = envCan({ copy, remote: isRemote })
  return (
    <>
      <div className="spread gap-4">
        <span className="xs muted">{t('env.intro')}</span>
        {/* none yet: the add form is already open below */}
        {can.secrets && sub === 'vars' && rows.length > 0 && (
          <button
            type="button"
            className="btn solid sm"
            aria-expanded={adding}
            onClick={() => setAdding(!adding)}
          >
            + {t('env.addVar')}
          </button>
        )}
      </div>
      <div className="spread gap-4 env-tabs">
        <Tabs className="bare">
          <Tab
            on={sub === 'vars'}
            onClick={() => setSub('vars')}
          >
            {t('env.vars')}
            {rows.length > 0 && <span className="meta">{rows.length}</span>}
          </Tab>
          <Tab
            on={sub === 'files'}
            onClick={() => setSub('files')}
          >
            {t('vault.files')}
            {files_.length > 0 && (
              <span className="meta">
                {files_.length}
                {conflicts > 0 && ` · ${t('env.conflicts', { n: conflicts })}`}
              </span>
            )}
          </Tab>
          {effH && (
            <Tab
              on={sub === 'eff'}
              onClick={() => setSub('eff')}
            >
              {t('env.effective')} <span className="mono">{effH.name}</span>
            </Tab>
          )}
        </Tabs>
        {sub === 'eff' && state.hosts.length > 1 && (
          <Select
            label={t('agents.col.host')}
            name="env-host"
            value={effH!.name}
            onChange={setEff}
            options={state.hosts.map((h) => ({
              value: h.name,
              label: h.connected ? h.name : `${h.name} · ${t('settings.nav.offline')}`,
            }))}
          />
        )}
      </div>
      {sub === 'vars' && (
        <Shared
          client={client}
          rows={rows}
          groups={vault.groups}
          src={vault.src}
          err={vault.err}
          copy={copy}
          reload={reload}
          adding={adding}
        />
      )}
      {sub === 'eff' && effH && (
        <fieldset
          className="host-page"
          disabled={!effH.connected}
          key={effH.name}
        >
          <EnvTab
            client={client}
            h={effH}
            toEnv={() => setSub('vars')}
          />
        </fieldset>
      )}
      {sub === 'files' && (
        <fieldset
          className="host-page"
          disabled={copy}
        >
          <VaultPage
            client={client}
            vault={vault}
            groupAt={(h) => group[h]}
          />
        </fieldset>
      )}
    </>
  )
}

// Shared: a row a name, its groups; its state on each host in its body.
function Shared({
  client,
  rows,
  groups,
  src,
  err,
  copy,
  reload,
  adding,
}: {
  client: Client
  rows: EnvRow[]
  groups: HostGroups | null
  src: string
  err: string
  copy: boolean
  reload: () => void
  adding: boolean // the head's Add variable: the add form shown
}) {
  const can = envCan({ copy, remote: isRemote })
  const w = envWrite(client.call)
  const s = useSave()
  const [open, setOpen] = useState<string | null>(null)
  const [edit, setEdit] = useState<string | null>(null) // the secret whose new value is typed in its body
  const [ask, setAsk] = useState<{ text: string; act: () => Promise<unknown> } | null>(null)
  const go = (p: () => Promise<unknown>) => s.go(p).then((ok) => (reload(), ok))
  const srcUp = state.hosts.some((h) => h.name === src && h.connected)
  const down = sourceDown(state.hosts)
  const [held, setHeld] = useState<string | null>(null) // a held one's new value: saved, still not sent
  const add = (kind: 'var' | 'secret', n: string, v: string) => {
    let was = false
    return go(() => (kind === 'var' ? w.setVar(n, v) : w.setSecret(n, v).then((e) => (was = !e.groups.length)))).then(
      (ok) => (ok && setHeld(was ? n : null), ok),
    )
  }
  const host = (n: string) => state.hosts.find((h) => h.name === n)!
  const [only, setOnly] = useState<'all' | 'secrets' | 'missing'>('all')
  const [q, setQ] = useState('')
  const missing = (r: EnvRow) => r.looks.filter((x) => x.l.k === 'missing').length
  const ql = q.trim().toLowerCase()
  const shown = rows.filter(
    (r) =>
      (only === 'all' || (only === 'secrets' ? r.kind === 'secret' : missing(r) > 0))
      && (!ql || r.name.toLowerCase().includes(ql)),
  )
  // its sync: on how many of the hosts it goes to it is as shared or own; how many lack a secret it names
  const sync = (r: EnvRow) => {
    const to = r.looks.filter((x) => x.l.k !== 'none')
    const ok = to.filter((x) => x.l.k === 'ok' || x.l.k === 'own').length,
      miss = missing(r)
    return (
      <span className={`xs${miss ? ' warn' : ''}`}>
        <StatusDot role={miss ? 'warn' : ok === to.length ? 'ok' : 'muted'} /> {ok} / {to.length}
        {miss > 0 && ` · ${t('env.missingN', { n: miss })}`}
      </span>
    )
  }
  const chip = (k: typeof only, label: string) => (
    <button
      type="button"
      className={`chip${only === k ? ' on' : ''}`}
      aria-pressed={only === k}
      onClick={() => setOnly(k)}
    >
      {label}
    </button>
  )
  const main = groups ? groupName(groups, groups.main) : '…'
  return (
    <>
      {isRemote && <div className="banner warn">{t('env.phone')}</div>}
      {down && <div className="banner warn">{t('env.sourceDown', { host: src })}</div>}
      <fieldset
        className="host-page"
        disabled={copy}
      >
        <Sec id="all">
          {can.secrets && adding && (
            <EnvAdd
              vars={can.vars}
              secrets={srcUp}
              busy={s.busy}
              add={add}
            />
          )}
          <Err e={err || s.err} />
          {held && (
            <div className="banner warn">
              {t('env.heldSaved', { name: held, group: main })}{' '}
              <button
                className="btn sm"
                disabled={!srcUp || !can.vars}
                onClick={() => void go(() => w.send(held)).then((ok) => ok && setHeld(null))}
              >
                {t('vault.send', { group: main })}
              </button>
            </div>
          )}
          {!!rows.length && (
            <div className="hrow flex-wrap">
              {chip('all', t('env.all'))}
              {chip('secrets', t('env.secretsOnly'))}
              {chip('missing', t('env.missingOn', { n: rows.filter((r) => missing(r) > 0).length }))}
              <span className="grow" />
              <input
                type="search"
                className="input"
                style={{ width: 220 }}
                placeholder={t('env.filter')}
                aria-label={t('env.filter')}
                value={q}
                spellCheck={false}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
          )}
          {!!rows.length && (
            <List
              label={t('env.vars')}
              className="kit-hosts"
              // a phone's: three columns, the value or the badge in the name's cell (the mockup's E)
              cols={
                isRemote
                  ? 'minmax(0, 1.3fr) minmax(0, 1fr) 88px'
                  : 'minmax(150px, 1.3fr) minmax(110px, 1fr) minmax(110px, 1fr) minmax(110px, 1fr)'
              }
              head={
                isRemote ? undefined : [t('env.col.key'), t('env.col.value'), t('env.col.scope'), t('env.col.sync')]
              }
              open={open ?? undefined}
              setOpen={(x) => setOpen(x ?? null)}
            >
              {shown.map((r) => (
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
                              className="hstack mono"
                            >
                              {r.kind === 'secret' && (
                                <span
                                  className="muted"
                                  role="img"
                                  title={t('vault.secret')}
                                  aria-label={t('vault.secret')}
                                >
                                  <Icon
                                    name="lock"
                                    size={14}
                                  />
                                </span>
                              )}
                              <b className="trunc">{r.name}</b>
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
                          <span className="meta">••••••••</span>
                          <span className="xs muted">
                            {` ${r.agent ? t('env.agentKey', { agent: r.agent }) : t('settings.secrets.updated', { date: dateText(r.e.at) })}`}
                          </span>
                        </>
                      ) : (
                        <span className="mono xs">{r.value}</span>
                      ),
                    ),
                    ...(isRemote ? [] : [groupsWord(groups, r.groups)]),
                    <span key="sync">{sync(r)}</span>,
                  ]}
                  body={
                    <>
                      {r.kind === 'secret' && (
                        <div className="ls-acts">
                          <b>{t('env.allChats')}</b>
                          <Switch
                            aria-label={`${t('env.allChats')}: ${r.name}`}
                            checked={r.allChats}
                            // taken: a group of it has a variable of its own by the name, which it would replace
                            disabled={!can.vars || s.busy || !rowCan(r).allChats}
                            title={r.taken ? t('env.allChatsHint') : undefined}
                            onChange={(e) => void go(() => w.allChats(r.name, e.target.checked, r.groups))}
                          />
                        </div>
                      )}
                      {groups && can.vars && (
                        <div className="ls-acts">
                          <b>{t('settings.page.groups')}</b>
                          <Toggles
                            label={t('settings.page.groups')}
                            on={r.groups}
                            disabled={s.busy}
                            onChange={(id) => void go(() => w.setGroups(r, flip(r.groups, id)))}
                            options={groupList(groups).map((x) => ({ value: x.id, label: x.name }))}
                          />
                        </div>
                      )}
                      <dl className="ls-facts">
                        {r.looks
                          .filter((x) => x.l.k !== 'none')
                          .map(({ host: hn, l, lacks }) => (
                            <Fragment key={hn}>
                              <dt className="mono">{hn}</dt>
                              <dd data-host={hn}>
                                <span className={`badge ${vaultRole(l)}`}>{vaultWord(l)}</span>
                                {l.k === 'missing' && (
                                  <span className="muted">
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
                                      className="btn sm"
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
                        <SecretValue
                          name={r.name}
                          busy={s.busy}
                          label={t('settings.secrets.replace')}
                          save={(v) => go(() => w.setSecret(r.name, v)).then((ok) => (ok && setEdit(null), ok))}
                        />
                      ) : (
                        <div className="ls-acts">
                          <span className="muted grow">{r.kind === 'secret' && t('env.allChatsHint')}</span>
                          {r.kind === 'secret' && rowCan(r).send && can.vars && (
                            <button
                              className="btn"
                              disabled={!srcUp}
                              onClick={() => void go(() => w.send(r.name))}
                            >
                              {t('vault.send', { group: main })}
                            </button>
                          )}
                          {r.kind === 'secret' && rowCan(r).replace && can.secrets && (
                            <button
                              className="btn"
                              disabled={!srcUp}
                              onClick={() => setEdit(r.name)}
                            >
                              {t('settings.secrets.replace')}
                            </button>
                          )}
                          {can.remove && (
                            <button
                              className="btn danger"
                              disabled={r.kind === 'secret' && !srcUp}
                              onClick={() =>
                                setAsk({
                                  text:
                                    r.kind === 'secret'
                                      ? t('confirm.removeSecret', { name: r.name })
                                      : t('tui.env.removeAsk', { name: r.name, host: t('env.shared') }),
                                  act: () =>
                                    go(() =>
                                      r.kind === 'secret'
                                        ? w.removeSecret(r, can.vars)
                                        : w.setVar(r.name, null, r.groups),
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
          {!!rows.length && !shown.length && <Empty>{t('settings.searchEmpty')}</Empty>}
          {!rows.length && can.secrets && !adding && (
            <EnvAdd
              vars={can.vars}
              secrets={srcUp}
              busy={s.busy}
              add={add}
            />
          )}
          <span className="xs muted">{t('vault.secretHint')}</span>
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

// Files: the vault's files for the hosts each names.
export function VaultPage({
  client,
  vault,
  groupAt,
}: {
  client: Call
  vault: ReturnType<typeof useVault>
  groupAt: (host: string) => GroupId | undefined
}) {
  const { src, v, st, load, groups } = vault
  const [open, setOpen] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [mode, setMode] = useState<0o600 | 0o644>(0o600)
  const [to, setTo] = useState<GroupId[] | null>(null) // a new file's groups; null: main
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
        groups: to ?? (groups ? [groups.main] : []),
      })
      setName('')
      setFile(null)
      await load()
    })
  const assign = (e: VaultEntry, ids: GroupId[]) =>
    s.go(() => client.call(src, 'vault.set', { kind: e.kind, name: e.name, groups: ids }).then(load))
  const seen = (e: VaultEntry, host: string) => st[host]?.files[e.name]?.sha256 ?? ''
  const take = (e: VaultEntry, h: HostState) => s.go(() => takeFile(client.call, src, h, e, seen(e, h.name)).then(load))
  const keep = (e: VaultEntry, host: string) =>
    s.go(() => client.call(host, 'vault.keep', { name: e.name, seen: seen(e, host) }).then(load))
  const title: ReactNode = (
    <>
      {t('vault.files')} <span className="lab-tag beta">{t('settings.beta')}</span>
    </>
  )
  return (
    <Sec
      id="vault"
      title={title}
    >
      <div className="banner warn">{t('vault.plain', { host: src || '…' })}</div>
      <Err e={vault.err || s.err} />
      {v && !entries.length && <Empty>{t('vault.none')}</Empty>}
      {!!entries.length && (
        <List
          label={t('vault.files')}
          className="kit-hosts"
          cols="minmax(160px, 1.4fr) minmax(152px, 1.2fr) 100px"
          act="112px"
          head={[t('vault.col.entry'), t('kits.col.state'), t('settings.page.groups')]}
          open={open ?? undefined}
          setOpen={(x) => setOpen(x ?? null)}
        >
          {entries.map((e) => {
            const looks = state.hosts.map((h) => ({ h, host: h.name, l: vaultLook(e, h, st[h.name], groupAt(h.name)) }))
            const row = vaultRow(e, looks)
            return (
              <ListRow
                key={e.id}
                id={e.id}
                name={e.name}
                off={!e.groups.length}
                cells={[
                  <span key="name">
                    <span className="mono">{e.name}</span>{' '}
                    <span className="muted mono">{(e.mode ?? 0o600).toString(8).padStart(4, '0')}</span>
                  </span>,
                  <ListStatus
                    key="st"
                    role={row.role}
                    word={row.word}
                    hollow={row.state === 'nowhere'}
                  />,
                  groupsWord(groups, e.groups),
                ]}
                action={
                  row.state === 'conflict' ? (
                    <button
                      className="btn sm"
                      onClick={() => setOpen(e.id)}
                    >
                      {t('kits.resolveRow')}
                    </button>
                  ) : undefined
                }
                body={
                  <>
                    {groups && (
                      <div className="ls-acts">
                        <b>{t('settings.page.groups')}</b>
                        <Toggles
                          label={t('settings.page.groups')}
                          disabled={s.busy} // a second pick reads the first one's groups
                          on={e.groups}
                          onChange={(id) => void assign(e, flip(e.groups, id))}
                          options={groupList(groups).map((x) => ({ value: x.id, label: x.name }))}
                        />
                      </div>
                    )}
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
                                  <span>{t('vault.own', { host: h.name, name: e.name })}</span>{' '}
                                  <button
                                    className="btn sm"
                                    onClick={() => void keep(e, h.name)}
                                  >
                                    {t('vault.keep', { host: h.name })}
                                  </button>{' '}
                                  {!isRemote && ( // not a paired device's (REMOTE_DENIED)
                                    <button
                                      className="btn sm solid"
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
                        className="btn danger"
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
      <div className="hrow gap-2">
        <button
          className="btn"
          onClick={() => pick.current?.click()}
        >
          {t('vault.pick')}
        </button>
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
        {file && <span className="mono muted">{`${file.name} · ${file.size} B`}</span>}
        <input
          className="input mono grow"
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
        {groups && (
          <Toggles
            label={t('settings.page.groups')}
            on={to ?? [groups.main]}
            onChange={(id) => setTo(flip(to ?? [groups.main], id))}
            options={groupList(groups).map((x) => ({ value: x.id, label: x.name }))}
          />
        )}
        <button
          className="btn solid"
          disabled={!name.trim() || !file}
          onClick={() => void add()}
        >
          {t('vault.addGo')}
        </button>
      </div>
      <p className="muted">{t('vault.fileHint')}</p>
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

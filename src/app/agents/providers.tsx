/** @jsxImportSource react */
// The providers an agent with providers (opencode) runs: the connected ones as a list, and a picker over its whole
// catalog (agent.providers). A key is a hostd secret <AGENT>_<VAR> behind the agent's env reference, which the agent
// reads; a provider's own sign-in (a browser, a device code) runs in a terminal and the agent keeps it.
import { Fragment, useContext, useState } from 'react'

import { dateText } from '../../client/time.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { secretRef, type AgentKind, type AgentProvider, type Result } from '../../protocol.ts'
import { Ctx, Err, useLoad } from '../settings/kit.tsx'
import { isRemote } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { MenuButton, Seg } from '../ui/menu.tsx'
import { ConfirmDialog, Dialog } from '../ui/ui.tsx'

const providerSecret = (a: AgentKind, v: string) => `${a.toUpperCase()}_${v}`
// The env names of the agent's env that reference their provider secret: the keys duckdock gives it.
export const providerRefs = (a: AgentKind, env: Record<string, string> | undefined) =>
  Object.keys(env ?? {}).filter((v) => env![v] === secretRef(providerSecret(a, v)))

// Shown first when the picker opens with no search: the ones most people add.
const FREQUENT = ['openrouter', 'anthropic', 'openai', 'deepseek', 'moonshotai', 'zai', 'alibaba', 'github-copilot']

type Save = (
  envVar: string,
  name: string,
) => (value: string | null | undefined, use: boolean, all?: boolean) => Promise<boolean>
type Props = {
  client: Client
  host: string
  a: AgentKind
  env: Record<string, string> | undefined
  secrets: Result<'secret.list'> | null
  save: Save
  login: (target: string) => void
  logout: (target: string) => void
}

const Mark = ({ name }: { name: string }) => <span className="prov-mark">{name.slice(0, 1).toUpperCase()}</span>

// Where a key goes: the shared list (every host) or this host's own (client/settings/env-list.ts saveKey). A moved panel's copy
// of dock.json (Ctx.copy) takes this host's alone: the shared list is read-only there.
function useKeyScope() {
  const copy = !!useContext(Ctx)?.copy
  const [want, set] = useState(true)
  const all = want && !copy
  const el = (
    <Seg
      name="key-scope"
      value={all ? 'all' : 'host'}
      onChange={(x) => set(x === 'all')}
      options={[
        { value: 'all', label: t('env.forAll'), disabled: copy, ...(copy && { title: t('settings.dockCopy') }) },
        { value: 'host', label: t('env.forHost') },
      ]}
    />
  )
  return { all, el }
}

// A write-only key: a secret plus the agent env entry referencing it, saved together with one mark.
export function KeyField({
  name,
  envVar,
  secrets,
  used,
  noRef,
  own,
  save,
}: {
  name: string
  envVar: string
  secrets: Result<'secret.list'> | null
  used: boolean
  noRef?: boolean // read by its name: no env reference to it
  own?: boolean // this host's alone: no choice of the shared list
  // value undefined: the secret stays as it is; all: into the shared list, else this host's own
  save: (value: string | null | undefined, use: boolean, all?: boolean) => Promise<boolean>
}) {
  const [v, setV] = useState('')
  const [edit, setEdit] = useState(false)
  const [ask, setAsk] = useState(false)
  const scope = useKeyScope()
  const set = secrets?.find((x) => x.name === name)
  // The vault's secret is not this host's to remove: only the reference to it goes.
  const shared = set?.from === 'vault'
  const fixed = isRemote && !noRef // a paired device replaces the key's value and no more (serve deniedWrite)
  const del =
    fixed || (shared && (noRef || !used)) ? null : (
      <>
        <button
          className="btn"
          type="button"
          onClick={() => (shared ? void save(undefined, false) : setAsk(true))}
        >
          {t('common.remove')}
        </button>
        {ask && (
          <ConfirmDialog
            text={t('confirm.removeSecret', { name })}
            act={() => save(null, false)}
            close={() => setAsk(false)}
          />
        )}
      </>
    )
  if (fixed && !(set && used))
    return (
      <div className="line-row">
        <span className="mono">{envVar}</span>
        <span className="muted grow">{t('env.onComputer')}</span>
      </div>
    )
  if (set && used && !edit) {
    return (
      <div className="line-row">
        <span className="mono">{envVar}</span>
        <span className="muted grow">
          {`${t('agents.keySet', { date: dateText(set.updatedAt) })} · ${t(shared ? 'env.forAll' : 'env.forHost').toLowerCase()}`}
        </span>
        {set.over && <span className="badge accent">{t('env.over')}</span>}
        <button
          className="btn"
          onClick={() => setEdit(true)}
        >
          {t('settings.secrets.replace')}
        </button>
        {del}
      </div>
    )
  }
  return (
    <>
      <form
        className="line-row"
        onSubmit={(e) => (
          e.preventDefault(),
          save(v, true, !own && scope.all).then((ok) => ok && (setV(''), setEdit(false)))
        )}
      >
        <span className="mono">{envVar}</span>
        <input
          type="password"
          className="input grow"
          autoComplete="new-password"
          name={`key-${envVar}`}
          placeholder={t('agents.keyPlaceholder')}
          value={v}
          onChange={(e) => setV(e.target.value)}
          required={!set || used}
        />
        {!own && scope.el}
        {set && !used && !v ? (
          <>
            <button
              type="button"
              className="btn solid"
              onClick={() => save(undefined, true)}
            >
              {t('agents.useSaved')}
            </button>
            {del}
          </>
        ) : (
          <button className="btn solid">{t('common.save')}</button>
        )}
        {edit && (
          <button
            className="btn"
            type="button"
            onClick={() => (setV(''), setEdit(false))}
          >
            {t('common.cancel')}
          </button>
        )}
      </form>
      {!own && <p className="muted">{t('env.keyHint')}</p>}
    </>
  )
}

// A key's form: one password field and Save; done runs after a save that went through.
function KeyForm({
  envVar,
  save,
  done,
  cancel,
}: {
  envVar: string
  save: (v: string, all: boolean) => Promise<boolean>
  done?: () => void
  cancel?: () => void
}) {
  const [v, setV] = useState('')
  const scope = useKeyScope()
  return (
    <form
      className="line-row"
      onSubmit={(e) => (e.preventDefault(), void save(v, scope.all).then((ok) => ok && (setV(''), done?.())))}
    >
      <input
        type="password"
        className="input grow mono"
        autoComplete="new-password"
        name={`key-${envVar}`}
        placeholder={envVar}
        value={v}
        onChange={(e) => setV(e.target.value)}
        required
      />
      {scope.el}
      <button className="btn solid">{t('common.save')}</button>
      {cancel && (
        <button
          type="button"
          className="btn ghost"
          onClick={cancel}
        >
          {t('common.cancel')}
        </button>
      )}
    </form>
  )
}

export function Providers({ client, host, a, env, secrets, save, login, logout }: Props) {
  // Asked fresh each time the section opens: a key or a terminal sign-in may have changed it since.
  const [list, err, reload] = useLoad(
    () => client.call(host, 'agent.providers', { agent: a, refresh: true }),
    [host, a],
  )
  const [edit, setEdit] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [drop, setDrop] = useState<string | null>(null) // the key whose Disconnect asks first
  const ours = (p: AgentProvider) => p.env.find((v) => env?.[v] === secretRef(providerSecret(a, v)))
  const keep = (envVar: string) => (v: string | null | undefined, use: boolean, all?: boolean) =>
    save(envVar, providerSecret(a, envVar))(v, use, all).then((ok) => (ok && void reload(), ok))
  const shown = (list ?? []).filter((p) => ours(p) || p.via || p.saved)
  return (
    <>
      {err && (
        <Err
          e={err}
          retry={reload}
        />
      )}
      {list && !shown.length && <div className="card dashed muted">{t('providers.none')}</div>}
      {shown.length > 0 && (
        <div className="card flush">
          {shown.map((p) => {
            const key = ours(p)
            const how = key
              ? t('providers.viaKey', { env: key })
              : p.saved
                ? t('providers.viaLogin')
                : t('providers.viaEnv', { env: p.via! })
            const items = key
              ? [
                  { label: t('providers.replace'), act: () => setEdit(p.id) },
                  ...(isRemote ? [] : [{ label: t('providers.disconnect'), danger: true, act: () => setDrop(key) }]),
                ]
              : p.saved
                ? [
                    { label: t('providers.relogin'), act: () => login(p.id) },
                    { label: t('providers.logout'), danger: true, act: () => logout(p.id) },
                  ]
                : null
            return (
              <Fragment key={p.id}>
                <div
                  className="line-row inset"
                  style={key ? { cursor: 'pointer' } : undefined}
                  onClick={key ? () => setEdit(edit === p.id ? null : p.id) : undefined}
                >
                  <Mark name={p.name} />
                  <span className="setting-label grow">
                    <b>{p.name}</b>
                    <small className="muted">{how}</small>
                  </span>
                  {items && (
                    <span onClick={(e) => e.stopPropagation()}>
                      <MenuButton
                        className="icon-btn"
                        label={t('providers.more', { name: p.name })}
                        items={() => items}
                      >
                        <Icon name="more" />
                      </MenuButton>
                    </span>
                  )}
                </div>
                {key && edit === p.id && (
                  <div className="prov-edit">
                    <KeyForm
                      envVar={key}
                      save={(v, all) => keep(key)(v, true, all)}
                      done={() => setEdit(null)}
                      cancel={() => setEdit(null)}
                    />
                  </div>
                )}
              </Fragment>
            )
          })}
        </div>
      )}
      <div className="hrow gap-2">
        <button
          className="btn"
          type="button"
          disabled={!list || isRemote}
          onClick={() => setAdding(true)}
        >
          <Icon
            name="plus"
            size={12}
          />{' '}
          {t('providers.add')}
        </button>
        <small className="muted">{t(isRemote ? 'env.onComputer' : 'providers.models')}</small>
      </div>
      {drop && (
        <ConfirmDialog
          text={
            // the vault's key is not this host's to remove: only the reference to it goes
            secrets?.find((x) => x.name === providerSecret(a, drop))?.from === 'vault'
              ? t('confirm.disconnectShared', { name: drop, host })
              : t('confirm.removeSecret', { name: providerSecret(a, drop) })
          }
          label={t('providers.disconnect')}
          act={() => keep(drop)(null, false)}
          close={() => setDrop(null)}
        />
      )}
      {adding && list && (
        <AddProvider
          host={host}
          list={list}
          on={(p) => !!(ours(p) || p.via || p.saved)}
          keep={keep}
          login={login}
          close={() => setAdding(false)}
        />
      )}
    </>
  )
}

// The picker: search over the catalog, the frequent ones on top with no search; a picked row opens its sign-in: a
// key when the provider reads one from env, a terminal sign-in when it has one of its own.
function AddProvider({
  host,
  list,
  on,
  keep,
  login,
  close,
}: {
  host: string
  list: AgentProvider[]
  on: (p: AgentProvider) => boolean
  keep: (envVar: string) => (v: string, use: boolean, all?: boolean) => Promise<boolean>
  login: (target: string) => void
  close: () => void
}) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const s = q.trim().toLowerCase()
  const hits = s ? list.filter((p) => p.name.toLowerCase().includes(s) || p.id.includes(s)) : list
  const groups: [string, AgentProvider[]][] = s
    ? [['', hits]]
    : [
        [t('providers.groupOn'), list.filter(on)],
        [t('providers.groupFrequent'), FREQUENT.flatMap((id) => list.filter((p) => p.id === id && !on(p)))],
        [t('providers.groupAll'), list.filter((p) => !on(p) && !FREQUENT.includes(p.id))],
      ]
  const row = (p: AgentProvider) => {
    const opened = open === p.id
    return (
      <div key={p.id}>
        <button
          className={`row${opened ? ' on' : ''}`}
          aria-expanded={opened}
          onClick={() => setOpen(opened ? null : p.id)}
        >
          <span className={`row-chev${opened ? ' open' : ''}`}>
            <Icon
              name="chevronRight"
              size={12}
            />
          </span>
          <Mark name={p.name} />
          <b>{p.name}</b>
          <span className="muted mono">{p.id}</span>
          <span className="grow" />
          {on(p) && (
            <span className="prov-tick">
              <Icon
                name="check"
                size={12}
              />{' '}
              {t('providers.connected')}
            </span>
          )}
        </button>
        {opened && (
          <div className="prov-form">
            {p.env[0] && (
              <>
                <b>{t('providers.key')}</b>
                <KeyForm
                  envVar={p.env[0]}
                  save={(v, all) => keep(p.env[0]!)(v, true, all)}
                  done={close}
                />
                <small className="muted">{t('providers.keyNote', { host, env: p.env[0] })}</small>
              </>
            )}
            {p.login && (
              <>
                <div>
                  <button
                    className="btn"
                    type="button"
                    onClick={() => (close(), login(p.id))}
                  >
                    <Icon
                      name="terminal"
                      size={12}
                    />{' '}
                    {t('providers.login')}
                  </button>
                </div>
                <small className="muted">{t('providers.loginNote')}</small>
              </>
            )}
          </div>
        )}
      </div>
    )
  }
  return (
    <Dialog
      className="picker prov-modal"
      onClose={close}
    >
      <h3>{t('providers.title', { host })}</h3>
      <input
        className="input"
        type="search"
        autoFocus
        placeholder={t('providers.search')}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="pick-list">
        {groups
          .filter(([, xs]) => xs.length)
          .map(([g, xs]) => (
            <div key={g}>
              {g && <div className="pick-group">{g}</div>}
              {xs.map(row)}
            </div>
          ))}
        {s && !hits.length && <div className="muted">{t('providers.noHits')}</div>}
      </div>
      <small className="muted">{t('providers.found', { n: hits.length, all: list.length })}</small>
    </Dialog>
  )
}

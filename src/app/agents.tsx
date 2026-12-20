/** @jsxImportSource react */
// Settings › Agents: a tab per agent (and TypeSafe: the factory's decision model): its sign-in (CLI login, an
// API key kept as a hostd secret behind a ${secret:NAME} env reference, or opencode's providers), every host's install
// and login, then the picked host's plan usage, defaults, proxy and paths, and the agent's own env. The loadout is
// app-wide (models.tsx).
import { type ReactNode, useEffect, useState } from 'react'

import { AGENT_TRAITS, isAgent } from '../agents.ts'
import { allows, deviceRow, policyNote } from '../client/agent-login.ts'
import { useSlowTick } from '../client/clock.ts'
import { saveKey } from '../client/env-list.ts'
import { toInstall } from '../client/installs.ts'
import { AGENT_NAME, TYPESAFE_NAME, agentHostLook, hostLook, signInLook } from '../client/look.ts'
import { canLogout, loginAuth, loginCmd, loginName, logoutCmd, type LoginKind } from '../client/native.ts'
import { rootBlocked, rootPatch, setCodexServer, type RootFix } from '../client/rules-edit.ts'
import { loadModels, loadUpdates, peekUpdates, usePageRead } from '../client/scope.ts'
import { ago, state } from '../client/store.ts'
import type { Client, HostState } from '../client/types.ts'
import { t, type MsgKey } from '../i18n/index.ts'
import type { Installable } from '../install-cmd.ts'
import {
  AGENTS,
  STYLES,
  secretRef,
  type AgentAuth,
  type AgentKind,
  type AgentSettings,
  type DockSettings,
  type HostSettings,
  type HostStatus,
  type LimitMode,
  limitModeOf,
  channelOf,
  CHANNEL_PICKS,
  type ChannelPick,
  planOn,
  steersOn,
  type ToolStatus,
  STYLE_DEFAULT,
  isForgeCli,
} from '../protocol.ts'
import { KeyField, providerRefs, Providers } from './agent-providers.tsx'
import { TypeSafeHosts } from './agents-typesafe.tsx'
import { useHostStatuses, type Known } from './hooks/use-host-statuses.ts'
import { useHostSettings } from './settings-host.tsx'
import {
  AutoField,
  Dirty,
  Err,
  KV,
  Mark,
  objOf,
  Over,
  patch,
  Row,
  rowsOf,
  Sec,
  useSave,
  empty,
  type Rows,
} from './settings-kit.tsx'
import { isRemote } from './tauri.ts'
import { AgentGlyph, Chev, Icon } from './ui/icons.tsx'
import { List, ListRow, ListStatus } from './ui/list.tsx'
import { MenuButton, Seg, type MenuItems } from './ui/menu.tsx'
import { Switch, Tab, Tabs } from './ui/ui.tsx'
import { Version } from './ui/version.tsx'
import { Usage, useUsage } from './usage.tsx'

// An agent's sign-in (its traits, no agent branch): two cards, its CLI login first, then an API key (the env the agent
// reads and the hostd secret behind it); or, with no cards, providers from the agent's catalog
// (agent-providers.tsx: a key, each a secret <AGENT>_<VAR> opencode reads from env, or the provider's own sign-in,
// which is what its CLI login is). codex's key goes through a provider of duckdock's own (adapters/codex.ts
// codexConfig): its ChatGPT login in ~/.codex/auth.json stays.
type Second = { key: { env: string; secret: string } } | { providers: true }
const secondOf = (a: AgentKind): Second => {
  const { providers, key } = AGENT_TRAITS[a]
  return providers || !key ? { providers: true } : { key }
}
// The second card in use on this host: its key, or one of its provider keys, set as the agent's env reference.
function secondOn(a: AgentKind, hs: HostSettings | null | undefined) {
  const x = secondOf(a),
    env = hs?.agents?.[a]?.env
  if ('key' in x) return env?.[x.key.env] === secretRef(x.key.secret)
  if ('providers' in x) return providerRefs(a, env).length > 0
  return false
}

export type AgentTab = AgentKind | 'typesafe'
const TABS: AgentTab[] = [...AGENTS, 'typesafe']
// grok's brew build names its public release after its own number: "grok 2.0.21 (…, public 1.0.112)".
const shortVersion = (v: string) => /public (\d+(?:\.\d+)+)/.exec(v)?.[1] ?? /\d+(?:\.\d+)+/.exec(v)?.[0] ?? v

// One host's sections of an agent, under its open row: its sign-in choice, usage, defaults, paths and env. A fieldset
// disables them while the host is offline.
export function AgentBody({
  client,
  h,
  a,
  hs,
  app,
  st,
  setHost,
  reloadSettings,
  file,
  login,
  logout,
  recheck,
  toAccounts,
}: {
  client: Client
  h: HostState
  a: AgentKind
  hs: HostSettings
  app: DockSettings // every host's, under the host's own
  st: HostStatus | null
  setHost: (p: unknown) => Promise<unknown>
  reloadSettings: () => unknown
  file?: ReactNode
  login: (target: string) => void // a provider's own sign-in, in a terminal
  logout: (target: string) => void
  recheck: () => void // the host's status again: a key changes its sign-in
  toAccounts?: () => void
}) {
  const host = h.name
  const cur: AgentSettings = hs.agents?.[a] ?? {}
  const auth: AgentAuth | undefined = st?.agents[a]
  const tool = st?.tools[a]
  const usage = useUsage(client, host, a, h.connected && !!tool)
  const s = useSave()
  const sign = useSave()
  const limitS = useSave()
  const chanS = useSave()
  const serverS = useSave()
  const warmS = useSave()
  const adv = useSave()
  const homeS = useSave() // its own: its error shows under the field
  const envSave = useSave()
  const { v: secrets, reload: reloadSecrets } = usePageRead(client.call, host, 'secrets')
  const [draft, setDraft] = useState<Rows | null>(null)
  const second = secondOf(a)
  const used = secondOn(a, hs)
  const [want, setWant] = useState<'cli' | 'second' | null>(null)
  // A providers agent has no choice: its CLI login is one provider's sign-in, listed and added among its providers. The
  // agent's config may allow one way alone (AgentAuth.policy): only that card shows.
  const can = { cli: allows(auth, 'login'), second: allows(auth, 'key') }
  const note = policyNote(a, auth)
  const mode =
    'providers' in second ? 'second' : !can.second ? 'cli' : !can.cli ? 'second' : (want ?? (used ? 'second' : 'cli'))
  const set = (k: keyof AgentSettings) => (v: string) => s.go(() => setHost({ agents: { [a]: { [k]: v || null } } }))
  // A root host's way out (rootPatch): its env var lands in an open raw-env draft too.
  const fixRoot = (how: RootFix) =>
    s.go(async () => {
      await setHost({ agents: { [a]: rootPatch(a, how) } })
      inDraft(AGENT_TRAITS[a].rootBypass!, '1')
    })
  // A typed save lands in an open raw-env draft too, which keeps its other edits. Names match trimmed, as the
  // draft's save reads them: every row naming k goes, one [k, v] takes the first one's place.
  const inDraft = (k: string, v: string | null) =>
    setDraft((d) => {
      if (!d) return d
      const i = d.findIndex(([x]) => x.trim() === k),
        rest = d.filter(([x]) => x.trim() !== k)
      if (v !== null) rest.splice(i < 0 ? rest.length : i, 0, [k, v])
      return rest
    })
  // Secret and env entry in one action. The reference goes before its secret does: an env never points at a
  // deleted secret, and a failed delete leaves an unused key that Remove clears again.
  const key = (envVar: string, name: string) => (value: string | null | undefined, use: boolean, all?: boolean) =>
    sign.go(async () => {
      if (value) await saveKey(client.call, client.on, host, name, value, all ?? true)
      const ref = use ? secretRef(name) : null
      if (ref !== (cur.env?.[envVar] ?? null)) await setHost({ agents: { [a]: { env: { [envVar]: ref } } } })
      inDraft(envVar, ref)
      // the vault's: hostd refuses it
      if (value === null && secrets?.find((x) => x.name === name)?.from !== 'vault')
        await client.call(host, 'secret.delete', { name })
      setWant(null)
      void reloadSecrets()
      recheck()
    })
  const envSet =
    (k: string, sv = adv) =>
    (v: string) =>
      sv.go(() => setHost({ agents: { [a]: { env: { [k]: v || null } } } }).then(() => inDraft(k, v || null)))
  // Back to the CLI login: the key references in use go from the agent's env (the keys stay saved as secrets).
  const toCli = () => {
    setWant('cli')
    const refs = 'key' in second ? [second.key.env] : []
    const gone = refs.filter((v) => cur.env?.[v]?.startsWith('${secret:'))
    if (gone.length)
      void sign.go(() =>
        setHost({ agents: { [a]: { env: Object.fromEntries(gone.map((v) => [v, null])) } } }).then(() => {
          gone.forEach((v) => inDraft(v, null))
          setWant(null)
        }),
      )
  }
  // the host's own, else every host's as saved
  const limit = limitModeOf(app, hs, a)
  const setLimit = (limitMode: LimitMode | null) => void limitS.go(() => setHost({ agents: { [a]: { limitMode } } }))
  // The release channel: the host's own, else every host's; the one the agent follows, read back after hostd wrote it.
  const allChan = app.agents?.[a]?.channel ?? 'unset'
  const chan = channelOf(app, hs, a)
  const follows = peekUpdates(host)?.channels?.[a]
  const setChan = (channel: ChannelPick | null) =>
    void chanS.go(() => setHost({ agents: { [a]: { channel } } }).then(() => loadUpdates(client, host)))
  const envRows = draft ?? rowsOf(cur.env)
  const envPatch = patch(cur.env, objOf(envRows))
  const a2 = AGENT_TRAITS[a].adv
  const traits = AGENT_TRAITS[a]
  // The sign-in's state: a key in use, else the CLI's login as the host sees it.
  const badge: [string, MsgKey] | null =
    mode === 'second' && used
      ? ['ok', 'agents.chip.keySet']
      : auth?.auth === 'ok'
        ? ['ok', 'agents.status.ok']
        : auth?.auth === 'missing'
          ? ['warn', 'agents.status.missing']
          : null
  const card = (on: boolean, icon: 'terminal' | 'key', label: string, sub: string | undefined, act: () => unknown) => (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      className={`card tight auth-card${on ? ' on' : ''}`}
      onClick={act}
      disabled={sign.busy || isRemote} // it sets the agent's variables: not a paired device's
    >
      <Icon
        name={icon}
        size={18}
      />
      <b>{label}</b>
      {sub && <small className="muted mono">{sub}</small>}
      {on && (
        <span className="tick">
          <Icon name="check" />
        </span>
      )}
    </button>
  )
  const local = (c: ReactNode) => (
    <fieldset
      className="host-page"
      disabled={!h.connected}
    >
      {c}
    </fieldset>
  )
  return (
    <>
      {local(
        <Sec
          id="signin"
          title={t('agents.signin')}
          head={
            <>
              {badge && <span className={`badge ${badge[0]}`}>{t(badge[1])}</span>}
              <span className="grow" />
              <Mark s={sign} />
            </>
          }
        >
          {!('providers' in second) && (
            <div
              className="auth-cards"
              role="radiogroup"
              aria-label={t('agents.signin')}
            >
              {can.cli && card(mode === 'cli', 'terminal', t('agents.cli'), loginCmd(a).join(' '), toCli)}
              {can.second && card(mode === 'second', 'key', t('agents.api'), second.key.env, () => setWant('second'))}
            </div>
          )}
          {note && <p className="muted">{note}</p>}
          {mode === 'second' && 'key' in second && (
            <KeyField
              name={second.key.secret}
              envVar={second.key.env}
              secrets={secrets}
              used={used}
              save={key(second.key.env, second.key.secret)}
            />
          )}
          {mode === 'second' && 'providers' in second && h.connected && (
            <Providers
              client={client}
              host={host}
              a={a}
              env={cur.env}
              secrets={secrets}
              save={key}
              login={login}
              logout={logout}
            />
          )}
          {auth?.warning && <div className="banner warn">{auth.warning}</div>}
          <Err e={sign.err} />
        </Sec>,
      )}
      {local(
        <>
          <Usage
            usage={usage}
            host={h.name}
            a={a}
            connected={h.connected && !!tool}
            api={mode === 'second' && used && 'key' in second}
            toAccounts={h.connected ? toAccounts : undefined}
            off={
              !h.connected
                ? t('usage.offline', { host })
                : st && !tool
                  ? t('agents.notInstalled', { agent: AGENT_NAME[a] })
                  : undefined
            }
          />
          {h.root && rootBlocked(hs, app?.env).includes(a) && (
            <div className="banner warn">
              {t('host.root.banner')}
              {!isRemote && (
                <>
                  <button
                    className="btn sm"
                    title={t('host.root.autoNote')}
                    onClick={() => fixRoot('auto')}
                  >
                    {t('host.root.toAuto')}
                  </button>
                  <button
                    className="btn sm"
                    title={t('host.root.bypassNote')}
                    onClick={() => fixRoot('bypass')}
                  >
                    {t('host.root.bypass')}
                  </button>
                </>
              )}
            </div>
          )}
          <Row
            id="defaults"
            title={t('settings.agents.defaultPermission')}
            desc={t('agents.permissionHint')}
            mark={<Mark s={s} />}
          >
            {/* unset is bypass: one option for both, a saved "bypass" stays until ask is picked */}
            <Seg
              name={`${a}-permission`}
              value={cur.defaultPermission === 'bypass' ? '' : (cur.defaultPermission ?? '')}
              onChange={set('defaultPermission')}
              options={[
                { value: '', label: t('chat.permDefault', { mode: t('perm.bypass') }) },
                { value: 'ask', label: t('perm.ask') },
                { value: 'auto', label: t('perm.auto') },
              ]}
            />
          </Row>
          <Err e={s.err} />
          {AGENT_TRAITS[a].keepWarm && (
            <>
              <Row
                id="keep-warm"
                title={t('agents.keepWarm')}
                desc={t('agents.keepWarmHint')}
                mark={<Mark s={warmS} />}
              >
                <Switch
                  aria-label={t('agents.keepWarm')}
                  checked={!!cur.keepWarm}
                  onChange={(e) => {
                    const on = e.target.checked
                    void warmS.go(() => setHost({ agents: { [a]: { keepWarm: on || null } } }))
                  }}
                />
              </Row>
              <Err e={warmS.err} />
            </>
          )}
          <Row
            id="usage-limit-mode"
            title={t('usageLimit.title')}
            mark={<Mark s={limitS} />}
          >
            <Over
              own={cur.limitMode !== undefined}
              inherited={t(`usageLimit.mode.${limit}`)}
              label={t('usageLimit.title')}
              onOwn={() => setLimit(limit)}
              onInherit={() => setLimit(null)}
            >
              <Seg
                name={`${a}-usage-limit`}
                label={t('usageLimit.title')}
                value={limit}
                onChange={setLimit}
                options={limitModes()}
              />
            </Over>
          </Row>
          <Err e={limitS.err} />
          {traits.channel && (
            <>
              <Row
                id="channel"
                title={t('agents.channel')}
                hint={
                  chan !== 'unset' && follows?.managed && follows.channel !== chan
                    ? t('agents.channelManaged', { agent: AGENT_NAME[a], channel: t(`channel.${follows.channel}`) })
                    : undefined
                }
                mark={<Mark s={chanS} />}
              >
                <Over
                  own={cur.channel !== undefined}
                  inherited={t(`channel.${allChan}`, { agent: AGENT_NAME[a] })}
                  label={t('agents.channel')}
                  onOwn={() => setChan(chan)}
                  onInherit={() => setChan(null)}
                >
                  <Seg
                    name={`${a}-channel`}
                    label={t('agents.channel')}
                    value={cur.channel ?? chan}
                    onChange={setChan}
                    options={channels(a)}
                  />
                </Over>
              </Row>
              <Err e={chanS.err || (follows?.error ?? '')} />
            </>
          )}
          {a === 'codex' && (
            <>
              <Row
                id="codex-server"
                title={t('perm.codexServer')}
                desc={t('perm.codexNote')}
                mark={<Mark s={serverS} />}
              >
                <Switch
                  aria-label={t('perm.codexServer')}
                  checked={!!hs.permissions?.codexServer}
                  onChange={(e) => {
                    const codexServer = e.target.checked
                    void serverS.go(() => setCodexServer(client.call, host, codexServer).then(reloadSettings))
                  }}
                />
              </Row>
              <Err e={serverS.err} />
            </>
          )}
          {file}
          <details className="section adv agent-adv">
            <summary>
              <Chev />
              <b>{t('agents.advTitle')}</b>
              <Mark s={adv} />
            </summary>
            <small className="muted">{t('agents.advNote')}</small>
            <AutoField
              label={t('agents.home', { v: traits.homeEnv })}
              value={cur.env?.[traits.homeEnv] ?? ''}
              save={envSet(traits.homeEnv, homeS)}
              disabled={isRemote}
              hint={homeS.err || undefined}
              placeholder={t('agents.homePlaceholder')}
              className="mono"
              name={`${a}-home`}
            />
            <div className="exe">
              <AutoField
                label={t('agents.executable')}
                value={cur.binary ?? ''}
                save={(v) => adv.go(() => setHost({ agents: { [a]: { binary: v || null } } }))}
                placeholder={tool?.path ?? t('settings.agents.binaryPlaceholder')}
                className="mono"
                name={`${a}-binary`}
              />
              <button
                className="btn"
                disabled={!cur.binary}
                onClick={() => adv.go(() => setHost({ agents: { [a]: { binary: null } } }))}
              >
                {t('agents.useSystem')}
              </button>
            </div>
            {a2.base && (
              <AutoField
                label={t('agents.baseUrl', { v: a2.base })}
                value={cur.env?.[a2.base] ?? ''}
                save={envSet(a2.base)}
                disabled={isRemote}
                placeholder="https://proxy.example.com/v1"
                className="mono"
                name={`${a}-base`}
              />
            )}
            {(can.second ? a2.keys : []).map((v) => {
              const name = `${a.toUpperCase()}_${v}`
              return (
                <KeyField
                  key={v}
                  name={name}
                  envVar={v}
                  secrets={secrets}
                  used={cur.env?.[v] === secretRef(name)}
                  save={key(v, name)}
                />
              )
            })}
            <Err e={adv.err} />
          </details>
          <details
            className="section adv"
            open={!!draft}
            hidden={isRemote}
          >
            <summary>
              <Chev />
              <b>{t('agents.envFor', { agent: AGENT_NAME[a] })}</b>
              <span className="muted">{t('agents.envNote')}</span>
              <Mark s={envSave} />
            </summary>
            <KV
              rows={envRows}
              set={setDraft}
              err={envSave.err}
              at={`host.agents.${a}.env`}
            />
            <Dirty
              on={!empty(envPatch)}
              s={envSave}
              discard={() => setDraft(null)}
              save={() =>
                envSave
                  .go(() => setHost({ agents: { [a]: { env: envPatch } } }))
                  .then((ok) => ok && (setDraft(null), reloadSettings()))
              }
            />
          </details>
        </>,
      )}
    </>
  )
}

type HostRowProps = {
  id: LoginKind
  h: HostState
  known?: Known
  recheck: () => void
  login: (device?: boolean) => void
  logout: () => void
  install: (t: Installable, up?: { via?: ToolStatus['via'] }) => void
}
type AgentHostProps = HostRowProps & {
  detail?: ReactNode
  setOn?: (on: boolean) => Promise<unknown> // an agent's: gh has none
}

function HostLogin({
  id,
  h,
  tool,
  auth,
  login,
  logout,
}: Pick<HostRowProps, 'id' | 'h' | 'login' | 'logout'> & {
  tool: ToolStatus | null | undefined
  auth?: AgentAuth
}) {
  if (toInstall(id, tool) || !allows(auth, 'login')) return null
  const run = (
    <button
      className="btn"
      type="button"
      title={t('settings.hosts.loginTip', { host: h.name, command: loginCmd(id, tool?.path).join(' ') })}
      onClick={() => login()}
    >
      {t('agents.login')}
    </button>
  )
  const more = [
    !isForgeCli(id) && deviceRow(h.name, id)
      ? {
          label: t('menu.loginDevice', { agent: loginName(id) }),
          hint: loginCmd(id, tool?.path, true).join(' '),
          act: () => login(true),
        }
      : null,
    auth?.auth === 'ok' && canLogout(id)
      ? { label: t('agents.logout'), hint: logoutCmd(id, tool?.path).join(' '), danger: true, act: logout }
      : null,
  ].filter((item) => item !== null)
  return more.length ? (
    <span className="split">
      {run}
      <MenuButton
        className="btn"
        label={t('agents.loginMenu')}
        items={() => more}
      >
        <Icon
          name="chevronDown"
          size={12}
        />
      </MenuButton>
    </span>
  ) : (
    run
  )
}

function HostVersion({ id, h, known, install }: Pick<HostRowProps, 'id' | 'h' | 'known' | 'install'>) {
  const tool = known?.st?.tools[id]
  if (h.connected && known?.st && !known.err)
    return (
      <Version
        host={h.name}
        tool={id}
        x={tool}
        install={install}
        short={shortVersion}
      />
    )
  return (
    <span
      className="mono"
      title={tool?.version ?? undefined}
    >
      {tool?.version ? shortVersion(tool.version) : '—'}
    </span>
  )
}

function AgentHostBody({ id, h, known, recheck, login, logout, setOn, detail }: AgentHostProps) {
  const save = useSave()
  const auth = loginAuth(known?.st, id)
  const on = !auth?.off
  const tool = known?.st?.tools[id]
  // "checked N ago" moves on by itself
  useSlowTick(known?.at !== undefined, known?.at)
  return (
    <>
      {h.connected ? (
        <>
          <div className="ls-acts agent-host-controls">
            {known?.st && !known.err && <HostLogin {...{ id, h, tool, auth, login, logout }} />}
            <button
              type="button"
              className="btn ghost"
              onClick={recheck}
            >
              <Icon
                name="refresh"
                size={14}
              />{' '}
              {t('host.check')}
            </button>
            {known?.at !== undefined && (
              <span className="muted">{t('agents.checkedAt', { ago: ago(Date.now() - known.at) })}</span>
            )}
            {auth && setOn && (
              <div className="hrow gap-2 flex-wrap ml-auto">
                <span>{t(on ? 'agents.on' : 'agents.off')}</span>
                <button
                  className="btn"
                  type="button"
                  disabled={save.busy || !!known?.err}
                  onClick={() => void save.go(() => setOn(!on))}
                >
                  {t(on ? 'agents.disableOn' : 'agents.enableOn', { host: h.name })}
                </button>
              </div>
            )}
          </div>
          {auth && setOn && (
            <p className="muted agent-host-effect">{t('agents.onTip', { agent: loginName(id), host: h.name })}</p>
          )}
          <Err e={save.err || known?.err || ''} />
        </>
      ) : (
        <p
          className="muted"
          role="status"
        >
          {h.error || (h.downSince ? t('agents.offline', { host: h.name }) : hostLook(h).word)}
        </p>
      )}
      {/* Keep the environment draft and its leave guard through a disconnect. */}
      <div hidden={!h.connected}>{detail}</div>
    </>
  )
}

function AgentHostRow(props: AgentHostProps) {
  const { id, h, known, login } = props
  const auth = loginAuth(known?.st, id)
  const tool = known?.st?.tools[id]
  const found = known?.st && !tool ? 'absent' : toInstall(id, tool) ? 'old' : 'ok'
  const { login: needsLogin, ...look } = agentHostLook(h, auth, found, known?.err ?? '')
  const signIn = signInLook(id, auth)
  return (
    <ListRow
      id={h.name}
      name={h.name}
      off={!!auth?.off && h.connected}
      cells={[
        h.name,
        <span
          key="status"
          title={
            h.error
            || known?.err
            || (known?.st && !tool ? t('agents.notInstalled', { agent: loginName(id) }) : undefined)
          }
        >
          <ListStatus {...look} />
        </span>,
        <HostVersion
          key="version"
          {...props}
        />,
        <span
          key="login"
          title={signIn.tip || undefined}
        >
          {signIn.method && <span className="agent-login-method trunc">{signIn.method}</span>}
          {signIn.who || (!signIn.method && '—')}
        </span>,
      ]}
      action={
        needsLogin
        && allows(auth, 'login') && (
          <button
            type="button"
            aria-label={t('agents.loginOn', { host: h.name })}
            className="btn sm solid"
            onClick={() => login()}
          >
            {t('agents.login')}
          </button>
        )
      }
      body={<AgentHostBody {...props} />}
    />
  )
}

export function HostsTable({
  id,
  hosts,
  sts,
  recheck,
  login,
  logout,
  install,
  setOn,
  open,
  setOpen,
  detail,
}: {
  id: LoginKind
  hosts: HostState[]
  sts: Record<string, Known>
  recheck: (host: string) => void
  login: (host: string, device?: boolean) => void
  logout: (host: string) => void
  install: (host: string, t: Installable, up?: { via?: ToolStatus['via'] }) => void
  setOn?: (host: string, on: boolean) => Promise<unknown>
  open?: string | null
  setOpen?: (host: string | undefined) => void
  detail?: (h: HostState) => ReactNode
}) {
  const row = (h: HostState): Omit<HostRowProps, 'id'> => ({
    h,
    known: sts[h.name],
    recheck: () => recheck(h.name),
    login: (device) => login(h.name, device),
    logout: () => logout(h.name),
    install: (x, up) => install(h.name, x, up),
  })
  return (
    <Sec
      id={isForgeCli(id) ? id : 'hosts'}
      title={isForgeCli(id) ? `${loginName(id)} CLI (${id})` : t('agents.hosts')}
    >
      <List
        className="agent-host-list"
        label={t('agents.hosts')}
        cols="minmax(0, 1fr) minmax(0, 1.3fr) minmax(88px, 1fr) minmax(0, 2fr)"
        act="var(--agent-login-width)"
        head={[t('agents.col.host'), t('agents.col.status'), t('agents.info.version'), t('agents.signin')]}
        open={open ?? undefined}
        setOpen={setOpen}
      >
        {hosts.map((h) => (
          <AgentHostRow
            key={`${id}/${h.name}`}
            id={id}
            {...row(h)}
            setOn={setOn && ((on) => setOn(h.name, on))}
            detail={detail?.(h)}
          />
        ))}
      </List>
      {isForgeCli(id) && <small className="muted">{t(`agents.cliNote.${id}`)}</small>}
    </Sec>
  )
}

// An agent's settings-file row: open it in an editor; "no file" once the host's status says there is none.
function FileRow({
  st,
  a,
  openFile,
  fileItems,
}: {
  st: HostStatus | null
  a: AgentKind
  openFile: (path: string) => void
  fileItems: (path: string) => MenuItems
}) {
  const file = st?.agents[a].configFile
  return (
    <Row
      id="file"
      title={t('agents.settingsFile')}
      desc={t('agents.settingsFileHint')}
      hint={file}
    >
      {!st ? null : !file ? (
        <span className="muted">{t('agents.noFile')}</span>
      ) : isRemote ? ( // the Mac's editor
        <span className="mono muted">{file}</span>
      ) : (
        <span className="split">
          <button
            className="btn"
            onClick={() => openFile(file)}
          >
            <Icon
              name="file"
              size={12}
            />{' '}
            {t('agents.open', { file: file.split('/').pop()! })}
          </button>
          <MenuButton
            className="btn"
            label={t('bar.editorTip')}
            items={() => fileItems(file)}
          >
            <Icon
              name="chevronDown"
              size={12}
            />
          </MenuButton>
        </span>
      )}
    </Row>
  )
}

// One host's sections of an agent, under its open row: that host's own settings, status and file.
function HostAgent({
  client,
  h,
  a,
  st,
  dock,
  openFile,
  fileItems,
  login,
  logout,
  recheck,
  toAccounts,
}: {
  client: Client
  h: HostState
  a: AgentKind
  st: HostStatus | null
  dock?: DockSettings // dock.json's app layer; unread (a paired device): the host's copy of it
  openFile: (host: string, path: string) => void
  fileItems: (host: string, path: string) => MenuItems
  login: (host: string, a: LoginKind, device?: boolean, target?: string) => void
  logout: (host: string, a: LoginKind, target?: string) => void
  recheck: () => void
  toAccounts?: () => void
}) {
  const { v, hs, err, setHost, reload } = useHostSettings(client, h)
  if (!hs) return err ? <Err e={err} /> : <div className="muted">{t('common.loading')}</div>
  return (
    <>
      <Err e={err} />
      <AgentBody
        key={`${h.name}/${a}`}
        client={client}
        h={h}
        a={a}
        hs={hs}
        app={dock ?? v?.app ?? {}}
        st={st}
        setHost={setHost}
        reloadSettings={reload}
        login={(target) => login(h.name, a, false, target)}
        logout={(target) => logout(h.name, a, target)}
        recheck={recheck}
        toAccounts={toAccounts}
        file={
          <FileRow
            st={st}
            a={a}
            openFile={(p) => openFile(h.name, p)}
            fileItems={(p) => fileItems(h.name, p)}
          />
        }
      />
    </>
  )
}

const channels = (a: AgentKind) =>
  CHANNEL_PICKS.map((value) => ({ value, label: t(`channel.${value}`, { agent: AGENT_NAME[a] }) }))
const limitModes = () =>
  (['manual', 'auto'] as const).map((value) => ({
    value,
    label: t(`usageLimit.mode.${value}`),
  }))

// An agent's update channel, every host's (the app layer).
function Channel({
  client,
  agent,
  dock,
  off,
  saveDock,
}: {
  client: Client
  agent: AgentKind
  dock: DockSettings | undefined
  off: boolean
  saveDock: (patch: unknown) => Promise<unknown>
}) {
  const s = useSave()
  return (
    <Sec
      id="updates"
      title={t('agents.updates')}
      head={<span className="badge mono">{t('settings.newChatsScope')}</span>}
    >
      <fieldset
        className="host-page"
        disabled={off}
      >
        <Row
          id="channel"
          title={t('agents.channel')}
          desc={t('agents.channelHint', { agent: AGENT_NAME[agent] })}
          mark={<Mark s={s} />}
        >
          <Seg
            name={`${agent}-channel`}
            label={t('agents.channel')}
            value={dock?.agents?.[agent]?.channel ?? 'unset'}
            onChange={(channel) =>
              s.go(() =>
                saveDock({ agents: { [agent]: { channel: channel === 'unset' ? null : channel } } }).then(() =>
                  Promise.all(state.hosts.filter((o) => o.connected).map((o) => loadUpdates(client, o.name))),
                ),
              )
            }
            options={channels(agent)}
          />
        </Row>
        <Err e={s.err} />
      </fieldset>
    </Sec>
  )
}

// Settings › Agents: plan mode and answer style for every host (the app layer, dock.json), then a tab per
// agent and TypeSafe. An agent's tab lists every host; a click on a row opens that host's sections under it, one host at
// a time. TypeSafe lists every host too. A tool on no host, or an agent off on all of them, dims its tab.
export function AgentsPage({
  client,
  h,
  agent,
  setAgent,
  row,
  toAccounts,
  login,
  logout,
  install,
  openFile,
  fileItems,
  dock,
  dockBad,
  saveDock,
  guard,
}: {
  client: Client
  h: HostState
  agent: AgentTab
  setAgent: (a: AgentTab) => void
  row?: string // a link's host row: open at first
  toAccounts?: () => void
  login: (host: string, a: LoginKind, device?: boolean, target?: string) => void
  logout: (host: string, a: LoginKind, target?: string) => void
  install: (host: string, t: Installable, up?: { via?: ToolStatus['via'] }) => void
  openFile: (host: string, path: string) => void
  fileItems: (host: string, path: string) => MenuItems
  dock: DockSettings | undefined // dock.json's app layer as last read; undefined: not read yet
  dockBad: boolean // dock.json does not parse: its banner says why, nothing saves into it
  saveDock: (patch: unknown) => Promise<unknown>
  guard: (go: () => void) => void // asks first while the open host's env draft is unsaved
}) {
  const host = h.name
  const planS = useSave(),
    streamS = useSave(),
    suggestS = useSave(),
    groupS = useSave(),
    styleS = useSave(),
    steerS = useSave(),
    limitS = useSave()
  const [open, setOpen] = useState<string | null>(row ?? null) // the open host row: none till the human opens one, or a link's
  const { sts, ask } = useHostStatuses(client)
  const st = sts[host]?.st ?? null
  // A tool on no host whose status is known, or an agent off on all of them, dims its tab.
  const known = state.hosts.flatMap((o) => sts[o.name]?.st ?? [])
  const off = (x: AgentTab) =>
    x !== 'typesafe' && known.length > 0 && known.every((x2) => !x2.tools[x] || (isAgent(x) && x2.agents[x].off))
  useEffect(
    () => void (h.connected && AGENTS.forEach((a) => st?.tools[a] && loadModels((...x) => client.call(...x), host, a))),
    [host, h.connected, st],
  )
  const table = (id: AgentKind) => (
    <HostsTable
      id={id}
      hosts={state.hosts}
      sts={sts}
      recheck={(n) => void ask(n, true)}
      login={(on, device) => login(on, id, device)}
      logout={(on) => logout(on, id)}
      install={install}
      open={open}
      setOpen={(n) => guard(() => setOpen(n ?? null))}
      detail={(o) => (
        <HostAgent
          client={client}
          h={o}
          a={id}
          st={sts[o.name]?.st ?? null}
          dock={dockBad ? undefined : dock}
          openFile={openFile}
          fileItems={fileItems}
          login={login}
          logout={logout}
          recheck={() => void ask(o.name, true)}
          toAccounts={toAccounts}
        />
      )}
      setOn={(n, on) =>
        client
          .call(n, 'settings.setHost', { patch: { agents: { [id]: { off: on ? null : true } } } })
          .then(() => ask(n, true))
      }
    />
  )
  return (
    <>
      <Sec
        id="new-chats"
        title={t('settings.newChats')}
        head={<span className="badge mono">{t('settings.newChatsScope')}</span>}
      >
        <fieldset
          className="host-page"
          disabled={!dock || dockBad}
        >
          <Row
            id="plan"
            title={t('settings.plan')}
            desc={t('settings.planAll')}
            mark={<Mark s={planS} />}
          >
            <Seg
              name="plan"
              label={t('settings.plan')}
              value={planOn(dock?.plan) ? 'plan' : 'off'}
              onChange={(v) => planS.go(() => saveDock({ plan: v === 'plan' ? null : false }))}
              options={[
                { value: 'off', label: t('settings.switchOff') },
                { value: 'plan', label: t('settings.planOn') },
              ]}
            />
          </Row>
          <Err e={planS.err} />
          <Row
            id="steer"
            title={t('settings.steer')}
            desc={t('settings.steerAll')}
            mark={<Mark s={steerS} />}
          >
            <Seg
              name="steer"
              label={t('settings.steer')}
              value={steersOn(dock) ? 'steer' : 'queue'}
              onChange={(v) => steerS.go(() => saveDock({ steer: v === 'steer' }))}
              options={(['steer', 'queue'] as const).map((value) => ({ value, label: t(`settings.steer.${value}`) }))}
            />
          </Row>
          <Err e={steerS.err} />
          <Row
            id="style"
            title={t('settings.style')}
            mark={<Mark s={styleS} />}
          >
            <Seg
              name="style"
              label={t('settings.style')}
              value={dock?.style ?? STYLE_DEFAULT}
              onChange={(v) => styleS.go(() => saveDock({ style: v === STYLE_DEFAULT ? null : v }))}
              options={STYLES.map((v) => ({
                value: v,
                label: t(`settings.style.${v}`),
                title: t(`settings.style.${v}Hint`),
              }))}
            />
          </Row>
          <Err e={styleS.err} />
          <Row
            id="usage-limit"
            title={t('usageLimit.title')}
            desc={t('usageLimit.all')}
            mark={<Mark s={limitS} />}
          >
            <Seg
              name="usage-limit"
              label={t('usageLimit.title')}
              value={dock?.limitMode ?? 'manual'}
              onChange={(limitMode) => limitS.go(() => saveDock({ limitMode }))}
              options={limitModes()}
            />
          </Row>
          <Err e={limitS.err} />
          <Row
            id="stream"
            title={t('settings.stream')}
            desc={t('settings.streamAll')}
            mark={<Mark s={streamS} />}
          >
            <Seg
              name="stream"
              label={t('settings.stream')}
              value={dock?.stream ? 'on' : 'off'}
              onChange={(v) => streamS.go(() => saveDock({ stream: v === 'on' || null }))}
              options={[
                { value: 'off', label: t('settings.switchOff') },
                { value: 'on', label: t('settings.switchOn') },
              ]}
            />
          </Row>
          <Err e={streamS.err} />
          <Row
            id="suggest"
            title={t('settings.suggest')}
            desc={t('settings.suggestAll')}
            mark={<Mark s={suggestS} />}
          >
            <Seg
              name="suggest"
              label={t('settings.suggest')}
              value={dock?.suggest ? 'on' : 'off'}
              onChange={(v) => suggestS.go(() => saveDock({ suggest: v === 'on' || null }))}
              options={[
                { value: 'off', label: t('settings.switchOff') },
                { value: 'on', label: t('settings.switchOn') },
              ]}
            />
          </Row>
          <Err e={suggestS.err} />
          <Row
            id="group-steps"
            title={t('settings.groupSteps')}
            desc={t('settings.groupStepsAll')}
            mark={<Mark s={groupS} />}
          >
            <Seg
              name="group-steps"
              label={t('settings.groupSteps')}
              value={dock?.groupSteps === false ? 'off' : 'on'}
              onChange={(v) => groupS.go(() => saveDock({ groupSteps: v === 'on' ? null : false }))}
              options={[
                { value: 'off', label: t('settings.switchOff') },
                { value: 'on', label: t('settings.switchOn') },
              ]}
            />
          </Row>
          <Err e={groupS.err} />
        </fieldset>
      </Sec>
      <Tabs>
        {TABS.map((x) => (
          <Tab
            key={x}
            on={agent === x}
            className={off(x) ? 'off' : ''}
            data-agent={x}
            onClick={() => setAgent(x)}
          >
            {isAgent(x) ? (
              <>
                <AgentGlyph
                  agent={x}
                  size={14}
                />{' '}
                {AGENT_NAME[x]}
              </>
            ) : (
              TYPESAFE_NAME
            )}
          </Tab>
        ))}
      </Tabs>
      {isAgent(agent) && AGENT_TRAITS[agent].channel && (
        <Channel
          key={agent}
          client={client}
          agent={agent}
          dock={dock}
          off={!dock || dockBad}
          saveDock={saveDock}
        />
      )}
      {agent === 'typesafe' ? (
        <TypeSafeHosts
          client={client}
          open={open}
          setOpen={(n) => guard(() => setOpen(n ?? null))}
        />
      ) : (
        table(agent)
      )}
    </>
  )
}

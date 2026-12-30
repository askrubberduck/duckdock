/** @jsxImportSource react */
// One host's sections of an agent: its sign-in, usage, defaults, paths and env.
import { type ReactNode, useState } from 'react'

import { AGENT_TRAITS } from '../../agents.ts'
import { allows, policyNote } from '../../client/agents/login.ts'
import { loginCmd } from '../../client/agents/native.ts'
import { AGENT_NAME, agentName, COMPACT_PICKS, compactAtLabel } from '../../client/look.ts'
import { loadUpdates, peekUpdates, usePageRead } from '../../client/scope.ts'
import { saveKey } from '../../client/settings/env-list.ts'
import { rootBlocked, rootPatch, setCodexServer, type RootFix } from '../../client/settings/rules-edit.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t, type MsgKey } from '../../i18n/index.ts'
import {
  secretRef,
  type AgentAuth,
  type AgentId,
  type AgentKind,
  type AgentSettings,
  type DockSettings,
  type HostSettings,
  type HostStatus,
  type LimitMode,
  limitModeOf,
  channelOf,
  defaultPermissionOf,
  PERMISSIONS,
  type PermissionMode,
  CHANNEL_PICKS,
  type ChannelPick,
} from '../../protocol.ts'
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
} from '../settings/kit.tsx'
import { Usage, useUsage } from '../settings/usage.tsx'
import { isRemote } from '../tauri.ts'
import { Chev, Icon } from '../ui/icons.tsx'
import { Seg } from '../ui/menu.tsx'
import { Switch } from '../ui/ui.tsx'
import { KeyField, providerRefs, Providers } from './providers.tsx'

// An agent's sign-in (its traits, no agent branch): two cards, its CLI login first, then an API key (the env the agent
// reads and the hostd secret behind it); or, with no cards, providers from the agent's catalog
// (agents/providers.tsx: a key, each a secret <AGENT>_<VAR> opencode reads from env, or the provider's own sign-in,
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
  const compactS = useSave()
  const adv = useSave()
  const homeS = useSave() // its own: its error shows under the field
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
  const perm = defaultPermissionOf(app, hs, a, false)
  const setPerm = (defaultPermission: PermissionMode | null) =>
    void s.go(() => setHost({ agents: { [a]: { defaultPermission } } }))
  // The release channel: the host's own, else every host's; the one the agent follows, read back after hostd wrote it.
  const allChan = app.agents?.[a]?.channel ?? 'unset'
  const chan = channelOf(app, hs, a)
  const follows = peekUpdates(host)?.channels?.[a]
  const setChan = (channel: ChannelPick | null) =>
    void chanS.go(() => setHost({ agents: { [a]: { channel } } }).then(() => loadUpdates(client, host)))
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
            <Over
              own={cur.defaultPermission !== undefined}
              inherited={t(`perm.${defaultPermissionOf(app, undefined, a, false)}`)}
              label={t('settings.agents.defaultPermission')}
              onOwn={() => setPerm(perm)}
              onInherit={() => setPerm(null)}
            >
              <Seg
                name={`${a}-permission`}
                label={t('settings.agents.defaultPermission')}
                value={perm}
                onChange={setPerm}
                options={permissions()}
              />
            </Over>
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
          {AGENT_TRAITS[a].compactAt && (
            <>
              <Row
                id="compact-at"
                title={t('agents.compactAt')}
                desc={t('agents.compactAtHint')}
                mark={<Mark s={compactS} />}
              >
                <Seg
                  name={`${a}-compact-at`}
                  value={cur.compactAt ?? ''}
                  onChange={(v) => void compactS.go(() => setHost({ agents: { [a]: { compactAt: v || null } } }))}
                  options={COMPACT_PICKS.map((v) => ({ value: v, label: compactAtLabel(v) }))}
                />
              </Row>
              <Err e={compactS.err} />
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
          <AgentEnv
            a={a}
            env={cur.env}
            draft={draft}
            setDraft={setDraft}
            setHost={setHost}
            reload={reloadSettings}
          />
        </>,
      )}
    </>
  )
}

// An agent's own variables on a host; not on a paired device, which may not set them. The draft is its caller's.
export function AgentEnv({
  a,
  env,
  draft,
  setDraft,
  setHost,
  reload,
}: {
  a: AgentId
  env: AgentSettings['env']
  draft: Rows | null
  setDraft: (d: Rows | null) => void
  setHost: (p: unknown) => Promise<unknown>
  reload: () => unknown
}) {
  const save = useSave()
  const rows = draft ?? rowsOf(env)
  const diff = patch(env, objOf(rows))
  return (
    <details
      className="section adv"
      open={!!draft}
      hidden={isRemote}
    >
      <summary>
        <Chev />
        <b>{t('agents.envFor', { agent: agentName(a) })}</b>
        <span className="muted">{t('agents.envNote')}</span>
        <Mark s={save} />
      </summary>
      <KV
        rows={rows}
        set={setDraft}
        err={save.err}
        at={`host.agents.${a}.env`}
      />
      <Dirty
        on={!empty(diff)}
        s={save}
        discard={() => setDraft(null)}
        save={() =>
          save.go(() => setHost({ agents: { [a]: { env: diff } } })).then((ok) => ok && (setDraft(null), reload()))
        }
      />
    </details>
  )
}

export const channels = (a: AgentKind) =>
  CHANNEL_PICKS.map((value) => ({ value, label: t(`channel.${value}`, { agent: AGENT_NAME[a] }) }))
export const permissions = () => PERMISSIONS.map((value) => ({ value, label: t(`perm.${value}`) }))
export const limitModes = () =>
  (['manual', 'auto'] as const).map((value) => ({
    value,
    label: t(`usageLimit.mode.${value}`),
  }))

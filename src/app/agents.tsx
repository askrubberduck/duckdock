/** @jsxImportSource react */
// Settings › Agents: a tab per agent (and gh, and TypeSafe: the factory's decision model): its sign-in (CLI login, an
// API key kept as a hostd secret behind a ${secret:NAME} env reference, or opencode's providers), every host's install
// and login, then the picked host's plan usage, defaults, proxy and paths, and the agent's own env. The loadout is
// app-wide (models.tsx).
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react'

import { AGENT_TRAITS, isAgent } from '../agents.ts'
import type { Installable } from '../client/install.ts'
import { installed, installing, installKey } from '../client/installs.ts'
import { canLogout, loginCmd, logoutCmd, type LoginKind } from '../client/native.ts'
import { loadUpdates, msg, notifyError, state } from '../client/store.ts'
import type { Client, HostState } from '../client/types.ts'
import { locale, t, type MsgKey } from '../i18n/index.ts'
import {
  isV1,
  AGENTS,
  TYPESAFE_KEY,
  TYPESAFE_MODEL,
  TYPESAFE_URL,
  STYLES,
  type AgentAuth,
  type AgentKind,
  type AgentSettings,
  type DockSettings,
  type HostSettings,
  type HostStatus,
  type Result,
  type ToolStatus,
} from '../protocol.ts'
import { providerRefs, Providers, ref } from './agent-providers.tsx'
import { COLD, useSlice } from './hooks/use-slice.ts'
import { load, loadStatus } from './models.tsx'
import { useHostSettings } from './settings-host.tsx'
import {
  AutoField,
  Dirty,
  Err,
  KV,
  Mark,
  objOf,
  patch,
  remember,
  Row,
  rowsOf,
  Sec,
  useLoad,
  useSave,
  empty,
  type Rows,
} from './settings-kit.tsx'
import { AgentGlyph, Chev, Icon } from './ui/icons.tsx'
import { Chip, MenuButton, Seg, type MenuItems } from './ui/menu.tsx'
import { ConfirmDialog, IconButton, Switch, Tab, Tabs } from './ui/ui.tsx'
import { Usage, useUsage, MiniUsage } from './usage.tsx'

// An agent's sign-in (one table, no agent branch): two cards, its CLI login first, then an API key (the env the agent
// reads and the hostd secret behind it) or none, and why; or, with no cards, providers from the agent's catalog
// (agent-providers.tsx: a key, each a secret <AGENT>_<VAR> opencode reads from env, or the provider's own sign-in,
// which is what its CLI login is). codex: app-server
// reads neither CODEX_API_KEY nor OPENAI_API_KEY, and a key login would replace the host's ChatGPT login in
// ~/.codex/auth.json. agy takes no key.
type Second = { key: { env: string; secret: string } } | { providers: true } | { none: MsgKey }
const SIGNIN: Record<AgentKind, Second> = {
  claude: { key: { env: 'ANTHROPIC_API_KEY', secret: 'CLAUDE_API_KEY' } },
  codex: { none: 'agents.noKey.codex' },
  opencode: { providers: true },
  antigravity: { none: 'agents.noKey.antigravity' },
}
// The second card in use on this host: its key, or one of its provider keys, set as the agent's env reference.
function secondOn(a: AgentKind, hs: HostSettings | null | undefined) {
  const x = SIGNIN[a],
    env = hs?.agents?.[a]?.env
  if ('key' in x) return env?.[x.key.env] === ref(x.key.secret)
  if ('providers' in x) return providerRefs(a, env).length > 0
  return false
}

// A write-only key: a secret plus the agent env entry referencing it, saved together with one mark.
function KeyField({
  name,
  envVar,
  secrets,
  used,
  save,
}: {
  name: string
  envVar: string
  secrets: { name: string; updatedAt: number }[] | null
  used: boolean
  save: (value: string | null | undefined, use: boolean) => Promise<boolean> // value undefined: the secret stays as it is
}) {
  const [v, setV] = useState('')
  const [edit, setEdit] = useState(false)
  const [ask, setAsk] = useState(false)
  const set = secrets?.find((x) => x.name === name)
  const del = (
    <>
      <button
        type="button"
        onClick={() => setAsk(true)}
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
  if (set && used && !edit) {
    return (
      <div className="key-row">
        <span className="mono">{envVar}</span>
        <span className="dim small grow">
          {t('agents.keySet', { date: new Date(set.updatedAt).toLocaleDateString(locale()) })}
        </span>
        <button onClick={() => setEdit(true)}>{t('settings.secrets.replace')}</button>
        {del}
      </div>
    )
  }
  return (
    <form
      className="key-row"
      onSubmit={(e) => (e.preventDefault(), save(v, true).then((ok) => ok && (setV(''), setEdit(false))))}
    >
      <span className="mono">{envVar}</span>
      <input
        type="password"
        className="grow"
        autoComplete="new-password"
        name={`key-${envVar}`}
        placeholder={t('agents.keyPlaceholder')}
        value={v}
        onChange={(e) => setV(e.target.value)}
        required={!set || used}
      />
      {set && !used && !v ? (
        <>
          <button
            type="button"
            className="primary"
            onClick={() => save(undefined, true)}
          >
            {t('agents.useSaved')}
          </button>
          {del}
        </>
      ) : (
        <button className="primary">{t('common.save')}</button>
      )}
      {edit && (
        <button
          type="button"
          onClick={() => setEdit(false)}
        >
          {t('common.cancel')}
        </button>
      )}
    </form>
  )
}

// The pressed Install or Update while its hidden run goes (client/installs.ts): a disabled spinner.
export const Installing = ({ up, className }: { up?: boolean; className?: string }) => (
  <button
    className={className}
    disabled
  >
    <span
      className="spin"
      aria-hidden
    />{' '}
    {t(up ? 'install.updating' : 'install.installing')}
  </button>
)
// A missing tool's Install (or an opencode v1's upgrade): its method run hidden on the host (client/install.ts).
// upgrade: the tool is there but too old, so the button says so rather than "Install".
export function InstallButton({
  tool,
  host,
  install,
  upgrade,
}: {
  tool: Installable
  host: string
  install: (t: Installable) => void
  upgrade?: boolean
}) {
  useSlice(COLD)
  if (installing(installKey(host, tool))) return <Installing className="ghost" />
  return (
    <button
      className="ghost"
      title={t(upgrade ? 'install.upgradeTip' : 'install.tip', { tool, host })}
      onClick={() => install(tool)}
    >
      <Icon
        name="arrowDown"
        size={12}
      />{' '}
      {t(upgrade ? 'install.upgrade' : 'install.button')}
    </button>
  )
}
// A newer version of an installed tool (tool.updates, asked when the page opens): its update run hidden, the way the
// tool was installed (client/install.ts updateCmd).
export function UpdateButton({
  tool,
  host,
  x,
  install,
  short,
}: {
  tool: Installable
  host: string
  x: ToolStatus | null | undefined
  install: (t: Installable, up?: { via?: ToolStatus['via'] }) => void
  short?: boolean // the version alone after the arrow
}) {
  useSlice(COLD)
  const version = state.updates.get(host)?.latest[tool]
  if (version && x && installing(installKey(host, tool)))
    return (
      <Installing
        up
        className="ghost"
      />
    )
  return version && x ? (
    <button
      className="ghost"
      title={t('install.updateTip', { tool, host, version })}
      onClick={() => install(tool, { via: x.via })}
    >
      <Icon
        name="arrowUp"
        size={12}
      />{' '}
      {short ? version : t('install.update', { version })}
    </button>
  ) : null
}
// A tool to (re)install: missing, or still on a v1 where only v2 works (opencode).
export const toInstall = (tool: string, x: { version?: string | null } | null | undefined) =>
  !x || (isAgent(tool) && AGENT_TRAITS[tool].needsV2 && isV1(x.version))

// Advanced: proxy & paths, typed fields over the agent's own env (the raw editor below lists them too): its home
// dir, proxy base URL and write-only keys (a hostd secret <AGENT>_<VAR> behind a ${secret:…} reference). opencode
// reads no single base URL; its provider keys are its sign-in.
const ADV: Record<AgentKind, { base?: string; keys: string[] }> = {
  claude: { base: 'ANTHROPIC_BASE_URL', keys: ['ANTHROPIC_AUTH_TOKEN'] },
  codex: { base: 'OPENAI_BASE_URL', keys: ['OPENAI_API_KEY'] },
  opencode: { keys: [] },
  antigravity: { keys: [] },
}

type AgentTab = AgentKind | 'gh' | 'typesafe'
const TABS: AgentTab[] = [...AGENTS, 'gh', 'typesafe']
type Chip = 'unknown' | 'offline' | 'keySet' | 'noKey'
const CHIP_CLASS: Record<Chip, string> = { unknown: '', offline: '', keySet: 'ok', noKey: 'warn' }
const shortVersion = (v?: string | null) => v?.match(/\d+(\.\d+)+/)?.[0] ?? v ?? ''

// One host's sections of an agent, under its open row: its sign-in choice, usage, defaults, paths and env. A fieldset
// disables them while the host is offline.
export function AgentBody({
  client,
  h,
  a,
  hs,
  st,
  setHost,
  reloadSettings,
  file,
  login,
  logout,
  recheck,
}: {
  client: Client
  h: HostState
  a: AgentKind
  hs: HostSettings
  st: HostStatus | null
  setHost: (p: unknown) => Promise<unknown>
  reloadSettings: () => void
  file?: ReactNode
  login: (target: string) => void // a provider's own sign-in, in a terminal
  logout: (target: string) => void
  recheck: () => void // the host's status again: a key changes its sign-in
}) {
  const host = h.name
  const cur: AgentSettings = hs.agents?.[a] ?? {}
  const auth: AgentAuth | undefined = st?.agents[a]
  const tool = st?.tools[a]
  const usage = useUsage(client, host, a, h.connected && !!tool)
  const s = useSave()
  const sign = useSave()
  const adv = useSave()
  const homeS = useSave() // its own: its error shows under the field
  const envSave = useSave()
  const [secrets, , reloadSecrets] = useLoad(
    () => remember(`${host}/secrets`, client.call(host, 'secret.list', {})),
    [host, h.connected],
    [host],
  )
  const [draft, setDraft] = useState<Rows | null>(null)
  const second = SIGNIN[a]
  const used = secondOn(a, hs)
  const [want, setWant] = useState<'cli' | 'second' | null>(null)
  // A providers agent has no choice: its CLI login is one provider's sign-in, listed and added among its providers.
  const mode = 'providers' in second ? 'second' : 'none' in second ? 'cli' : (want ?? (used ? 'second' : 'cli'))
  const set = (k: keyof AgentSettings) => (v: string) => s.go(() => setHost({ agents: { [a]: { [k]: v || null } } }))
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
  const key = (envVar: string, name: string) => (value: string | null | undefined, use: boolean) =>
    sign.go(async () => {
      if (value) await client.call(host, 'secret.set', { name, value })
      await setHost({ agents: { [a]: { env: { [envVar]: use ? ref(name) : null } } } })
      inDraft(envVar, use ? ref(name) : null)
      if (value === null) await client.call(host, 'secret.delete', { name })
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
  const envRows = draft ?? rowsOf(cur.env)
  const envPatch = patch(cur.env, objOf(envRows))
  const a2 = ADV[a]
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
  const card = (
    on: boolean,
    icon: 'terminal' | 'key',
    label: string,
    sub: string | undefined,
    act: () => unknown,
    na = false,
  ) => (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      className={`auth-card${on ? ' on' : ''}`}
      onClick={act}
      disabled={na || sign.busy}
    >
      <Icon
        name={icon}
        size={18}
      />
      <b>{label}</b>
      {sub && <small className="dim mono">{sub}</small>}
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
              {card(mode === 'cli', 'terminal', t('agents.cli'), loginCmd(a).join(' '), toCli)}
              {card(
                mode === 'second',
                'key',
                t('agents.api'),
                'key' in second ? second.key.env : undefined,
                () => setWant('second'),
                'none' in second,
              )}
            </div>
          )}
          {'none' in second && <small className="dim">{t(second.none)}</small>}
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
            a={a}
            connected={h.connected && !!tool}
            api={mode === 'second' && used && 'key' in second}
            off={
              !h.connected
                ? t('usage.offline', { host })
                : st && !tool
                  ? t('agents.notInstalled', { agent: a })
                  : undefined
            }
          />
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
              ]}
            />
          </Row>
          <Err e={s.err} />
          {file}
          <details className="card adv agent-adv">
            <summary>
              <Chev />
              <b>{t('agents.advTitle')}</b>
              <Mark s={adv} />
            </summary>
            <small className="dim">{t('agents.advNote')}</small>
            <AutoField
              label={t('agents.home', { v: traits.homeEnv })}
              value={cur.env?.[traits.homeEnv] ?? ''}
              save={envSet(traits.homeEnv, homeS)}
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
                placeholder="https://proxy.example.com/v1"
                className="mono"
                name={`${a}-base`}
              />
            )}
            {a2.keys.map((v) => {
              const name = `${a.toUpperCase()}_${v}`
              return (
                <KeyField
                  key={v}
                  name={name}
                  envVar={v}
                  secrets={secrets}
                  used={cur.env?.[v] === ref(name)}
                  save={key(v, name)}
                />
              )
            })}
            <Err e={adv.err} />
          </details>
          <details
            className="card adv"
            open={!!draft}
          >
            <summary>
              <Chev />
              <b>{t('agents.envFor', { agent: a })}</b>
              <span className="dim small">{t('agents.envNote')}</span>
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

type Known = { st: HostStatus | null; err: string }
type HostRowProps = {
  id: AgentKind | 'gh'
  h: HostState
  st: HostStatus | null
  err: string
  recheck: () => void
  login: (device?: boolean) => void
  logout: () => void
  install: (t: Installable, up?: { via?: ToolStatus['via'] }) => void
  setOn?: (on: boolean) => void // an agent's: turn it on or off on this host (gh has none)
  open?: boolean // its sections show under it
  toggle?: () => void // a click on the row (not on one of its controls) opens or closes them; none: gh, offline
}
// One host in a tool's hosts table: its state, version, sign-in and account (the CLI's detail), and Run login,
// Install or Update, Refresh (hostd asks each CLI's status command again: versions and sign-in, no model call, no
// tokens). Offline: dimmed, no actions.
function HostRow({ id, h, st, err, recheck, login, logout, install, setOn, open, toggle }: HostRowProps) {
  const tool = st?.tools[id],
    auth = id === 'gh' ? st?.gh : st?.agents[id]
  const dot = !st ? '' : auth?.auth === 'ok' ? 'ok' : auth?.auth === 'missing' || !tool ? 'err' : ''
  // No status (offline and never seen, failed or still loading): unknown, not "not installed".
  const status = !st
    ? err
      ? err
      : h.connected
        ? t('common.loading')
        : t('agents.offline', { host: h.name })
    : !tool
      ? t('agents.notInstalled', { agent: id })
      : t(`agents.status.${auth?.auth ?? 'unknown'}` as MsgKey)
  // One line: signed in, the account (all the CLI's rows in the tooltip); else the state, the CLI's hint in the tooltip.
  const info = new Map(auth?.info)
  // the CLI's own words stay in the tooltip: a status word here, in the human's language
  const account = st && tool && auth?.auth === 'ok' ? (info.get('email') ?? info.get('account') ?? status) : status
  const tip =
    auth?.auth === 'ok'
      ? auth.info
          ?.filter(([k]) => k !== 'version')
          .map(([k, v]) => `${t(`agents.info.${k}` as MsgKey)}: ${v}`)
          .join('\n')
      : auth?.detail
  const run = (
    // the command in the tooltip
    <button
      title={t('settings.hosts.loginTip', { host: h.name, command: loginCmd(id, tool?.path).join(' ') })}
      onClick={() => login()}
    >
      {t('agents.login')}
    </button>
  )
  const more = [
    id !== 'gh' && AGENT_TRAITS[id].deviceLogin && h.name !== 'local' // a remote one can log in with a device code too
      ? { label: t('menu.loginDevice'), hint: loginCmd(id, undefined, true).join(' '), act: () => login(true) }
      : null,
    auth?.auth === 'ok' && canLogout(id)
      ? { label: t('agents.logout'), hint: logoutCmd(id, tool?.path).join(' '), danger: true, act: logout }
      : null,
  ].filter((x) => x !== null)
  const off = id !== 'gh' && !!st?.agents[id].off
  return (
    <tr
      className={[h.connected ? (off ? 'agent-off' : '') : 'off', open ? 'open' : '', toggle ? 'opens' : '']
        .filter(Boolean)
        .join(' ')}
      data-host={h.name}
      // a mouse shortcut for the host's button: not a click on a control, a portaled menu or a text selection
      onClick={
        toggle
        && ((e) =>
          e.currentTarget.contains(e.target as Node)
          && !(e.target as Element).closest('button, input, a, select, label, textarea, [role=menuitem]')
          && !getSelection()?.toString()
          && toggle())
      }
    >
      {setOn && (
        <td>
          <Switch
            name={`${id}-on-${h.name}`}
            aria-label={t('agents.on')}
            title={t('agents.onTip', { agent: id, host: h.name })}
            checked={!off}
            disabled={!h.connected}
            onChange={(e) => setOn(e.target.checked)}
          />
        </td>
      )}
      <td>
        {toggle ? (
          <button
            type="button"
            className="ghost row-open"
            aria-expanded={!!open}
            aria-controls={`agent-host-${id}-${h.name}`}
            onClick={toggle}
          >
            <span className={`row-chev${open ? ' open' : ''}`}>
              <Chev />
            </span>
            <span className={`dot ${dot}`} /> <span className="mono">{h.name}</span>
          </button>
        ) : (
          <>
            <span className={`dot ${dot}`} /> <span className="mono">{h.name}</span>
          </>
        )}
      </td>
      <td
        className="mono"
        title={tool?.version ?? undefined}
      >
        {shortVersion(tool?.version)}
      </td>
      <td title={tip || undefined}>{account}</td>
      <td>
        {h.connected && (
          <div className="row-actions">
            {st
              && (toInstall(id, tool) ? (
                <InstallButton
                  tool={id}
                  host={h.name}
                  install={install}
                  upgrade={!!tool}
                />
              ) : (
                <>
                  {more.length ? (
                    <span className="split">
                      {run}
                      <MenuButton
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
                  )}
                  <UpdateButton
                    tool={id}
                    host={h.name}
                    x={tool}
                    install={install}
                    short
                  />
                </>
              ))}
            <IconButton
              icon="refresh"
              label={t('common.refresh')}
              onClick={recheck}
            />
          </div>
        )}
      </td>
    </tr>
  )
}
// A tool on every host, connected or not: one row each, from the page's statuses.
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
  toggle,
  detail,
}: {
  id: AgentKind | 'gh'
  hosts: HostState[]
  sts: Record<string, Known>
  recheck: (host: string) => void
  login: (host: string, device?: boolean) => void
  logout: (host: string) => void
  install: (host: string, t: Installable, up?: { via?: ToolStatus['via'] }) => void
  setOn?: (host: string, on: boolean) => void
  open?: string | null // the host whose row is open
  toggle?: (host: string) => void
  detail?: (h: HostState) => ReactNode // an open row's sections
}) {
  return (
    <Sec
      id="hosts"
      title={t('agents.hosts')}
    >
      <table className="table agent-hosts">
        <thead>
          <tr>
            {setOn && <th>{t('agents.on')}</th>}
            <th>{t('agents.col.host')}</th>
            <th>{t('agents.info.version')}</th>
            <th>{t('agents.info.account')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {hosts.map((o) => {
            const shown = detail && open === o.name // an open host gone offline stays open, disabled
            return (
              <Fragment key={o.name}>
                <HostRow
                  id={id}
                  h={o}
                  st={sts[o.name]?.st ?? null}
                  err={sts[o.name]?.err ?? ''}
                  recheck={() => recheck(o.name)}
                  login={(device) => login(o.name, device)}
                  logout={() => logout(o.name)}
                  install={(x, up) => install(o.name, x, up)}
                  setOn={setOn && ((on) => setOn(o.name, on))}
                  open={!!shown}
                  toggle={detail && toggle && (o.connected || shown) ? () => toggle(o.name) : undefined}
                />
                {shown && (
                  <tr
                    id={`agent-host-${id}-${o.name}`}
                    className="detail"
                  >
                    <td colSpan={setOn ? 5 : 4}>{detail(o)}</td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
      </table>
      {id === 'gh' && <small className="dim">{t('agents.ghNote')}</small>}
    </Sec>
  )
}

// An agent's tab label: its usage as cached or as it arrives live (the open tab's body asks for it).
function TabLabel({ client, host, a }: { client: Client; host: string; a: AgentKind }) {
  const [u] = useUsage(client, host, a, false)
  return (
    <>
      <AgentGlyph
        agent={a}
        size={14}
      />{' '}
      {a} <MiniUsage u={u} />
    </>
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
        <span className="dim">{t('agents.noFile')}</span>
      ) : (
        <span className="split">
          <button onClick={() => openFile(file)}>
            <Icon
              name="file"
              size={12}
            />{' '}
            {t('agents.open', { file: file.split('/').pop()! })}
          </button>
          <MenuButton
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
  openFile,
  fileItems,
  login,
  logout,
  recheck,
}: {
  client: Client
  h: HostState
  a: AgentKind
  st: HostStatus | null
  openFile: (host: string, path: string) => void
  fileItems: (host: string, path: string) => MenuItems
  login: (host: string, a: LoginKind, device?: boolean, target?: string) => void
  logout: (host: string, a: LoginKind, target?: string) => void
  recheck: () => void
}) {
  const { hs, err, setHost, reload } = useHostSettings(client, h)
  if (!hs) return err ? <Err e={err} /> : <div className="dim">{t('common.loading')}</div>
  return (
    <>
      <Err e={err} />
      <AgentBody
        key={`${h.name}/${a}`}
        client={client}
        h={h}
        a={a}
        hs={hs}
        st={st}
        setHost={setHost}
        reloadSettings={reload}
        login={(target) => login(h.name, a, false, target)}
        logout={(target) => logout(h.name, a, target)}
        recheck={recheck}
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

// Settings › Agents: plan mode and writing style for every host (the app layer, dock.json; a host's own on its host
// page), then a tab per agent, gh and TypeSafe. An agent's tab lists every host; a click on a row opens that host's
// sections under it, one host at a time. gh lists every host too; TypeSafe is the head's host's. A tool on no host, or
// an agent off on all of them, dims its tab.
export function AgentsPage({
  client,
  h,
  agent,
  setAgent,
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
  useSlice(COLD)
  const host = h.name
  const { hs: got, setHost } = useHostSettings(client, h) // TypeSafe's, the head's host
  const planS = useSave(),
    styleS = useSave()
  const [open, setOpen] = useState<string | null>(host)
  // Every host's status, for every tab: asked when the page opens and when the host (re)connects, the cached answer
  // (useStatus's); Refresh asks it fresh. Its tools' updates once a page, when it is first connected.
  const [sts, setSts] = useState<Record<string, Known>>({})
  const asked = useRef(new Map<string, string>()),
    updated = useRef(new Set<string>())
  const ask = (n: string, refresh = false) =>
    remember(`${n}/status`, client.call(n, 'host.status', refresh ? { refresh } : {})).then(
      (x) => setSts((o) => ({ ...o, [n]: { st: x, err: '' } })),
      (e) => setSts((o) => ({ ...o, [n]: { st: null, err: msg(e) } })),
    )
  // An install done there (client/installs.ts) asks again too.
  const linkOf = (o: HostState) => `${o.connected}:${installed(o.name)}`
  const links = state.hosts.map((o) => `${o.name}:${linkOf(o)}`).join()
  useEffect(() => {
    for (const o of state.hosts) {
      if (asked.current.get(o.name) !== linkOf(o)) (asked.current.set(o.name, linkOf(o)), void ask(o.name))
      if (o.connected && !updated.current.has(o.name)) (updated.current.add(o.name), void loadUpdates(client, o.name))
    }
  }, [links])
  const st = sts[host]?.st ?? null
  // A tool on no host whose status is known, or an agent off on all of them, dims its tab.
  const known = state.hosts.flatMap((o) => sts[o.name]?.st ?? [])
  const off = (x: AgentTab) =>
    x !== 'typesafe' && known.length > 0 && known.every((x2) => !x2.tools[x] || (isAgent(x) && x2.agents[x].off))
  useEffect(
    () => void (h.connected && AGENTS.forEach((a) => st?.tools[a] && load((...x) => client.call(...x), host, a))),
    [host, h.connected, st],
  )
  const table = (id: AgentKind | 'gh') => (
    <HostsTable
      id={id}
      hosts={state.hosts}
      sts={sts}
      recheck={(n) => void ask(n, true)}
      login={(on, device) => login(on, id, device)}
      logout={(on) => logout(on, id)}
      install={install}
      open={open}
      toggle={(n) => guard(() => setOpen((o) => (o === n ? null : n)))}
      detail={
        id === 'gh'
          ? undefined
          : (o) => (
              <HostAgent
                client={client}
                h={o}
                a={id}
                st={sts[o.name]?.st ?? null}
                openFile={openFile}
                fileItems={fileItems}
                login={login}
                logout={logout}
                recheck={() => void ask(o.name, true)}
              />
            )
      }
      setOn={
        id === 'gh'
          ? undefined
          : (n, on) =>
              client
                .call(n, 'settings.setHost', { patch: { agents: { [id]: { off: on ? null : true } } } })
                .then(() => (ask(n, true), loadStatus((...x) => client.call(...x), n, true)), notifyError)
      }
    />
  )
  return (
    <>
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
          <Switch
            name="plan"
            aria-label={t('settings.plan')}
            checked={dock?.plan ?? true}
            onChange={(e) => planS.go(() => saveDock({ plan: e.target.checked ? null : false }))}
          />
        </Row>
        <Err e={planS.err} />
        <Row
          id="style"
          title={t('settings.style')}
          desc={t('settings.styleAll')}
          mark={<Mark s={styleS} />}
        >
          <Seg
            name="style"
            label={t('settings.style')}
            value={dock?.style ?? 'askrubberduck'}
            onChange={(v) => styleS.go(() => saveDock({ style: v === 'askrubberduck' ? null : v }))}
            options={STYLES.map((v) => ({
              value: v,
              label: t(`settings.style.${v}`),
              title: t(`settings.style.${v}Hint`),
            }))}
          />
        </Row>
        <Err e={styleS.err} />
      </fieldset>
      <Tabs>
        {TABS.map((x) => [
          x === 'gh' && (
            <span
              key="services"
              className="tab-group"
              aria-hidden="true"
            >
              {t('agents.services')}
            </span>
          ),
          <Tab
            key={x}
            on={agent === x}
            className={off(x) ? 'off' : ''}
            data-agent={x}
            onClick={() => setAgent(x)}
          >
            {isAgent(x) ? (
              <TabLabel
                client={client}
                host={open ?? host}
                a={x}
              />
            ) : x === 'gh' ? (
              'GitHub'
            ) : (
              'TypeSafe'
            )}
          </Tab>,
        ])}
      </Tabs>
      {agent === 'typesafe' ? (
        <fieldset
          className="host-page"
          disabled={!h.connected}
        >
          <TypeSafe
            client={client}
            h={h}
            hs={got ?? {}}
            setHost={setHost}
          />
        </fieldset>
      ) : (
        table(agent)
      )}
    </>
  )
}
// TypeSafe on the host: the System One decisions API the factory's watch and decide may use (protocol.ts GateConfig), not a
// chat agent. Its key the host secret TYPESAFE_KEY; its model and base URL HostSettings.typesafe.
export function TypeSafe({
  client,
  h,
  hs,
  setHost,
}: {
  client: Client
  h: HostState
  hs: HostSettings
  setHost: (p: unknown) => Promise<unknown>
}) {
  const host = h.name,
    s = useSave(),
    sign = useSave()
  const [secrets, , reloadSecrets] = useLoad(
    () => remember(`${host}/secrets`, client.call(host, 'secret.list', {})),
    [host, h.connected],
    [host],
  )
  const set = !!secrets?.some((x) => x.name === TYPESAFE_KEY)
  const save = (value: string | null | undefined) =>
    sign.go(async () => {
      if (value) await client.call(host, 'secret.set', { name: TYPESAFE_KEY, value })
      if (value === null) await client.call(host, 'secret.delete', { name: TYPESAFE_KEY })
      await reloadSecrets()
    })
  // The models the API lists, asked each time the tab opens with a key set (and when the URL or the key changes); a
  // failure keeps the text field.
  const url = hs.typesafe?.url
  const [listed, listErr] = useLoad(
    (): Promise<Result<'typesafe.models'> | null> =>
      h.connected && set ? client.call(host, 'typesafe.models', {}) : Promise.resolve(listed),
    [host, h.connected, url, set],
    [host, url, set],
  )
  const model = hs.typesafe?.model ?? '',
    names = listed?.models ?? [],
    listFail = listed?.error || listErr
  const chip: Chip = !h.connected ? 'offline' : !secrets ? 'unknown' : set ? 'keySet' : 'noKey'
  const field = (k: 'model' | 'url', placeholder: string) => (
    <AutoField
      label={t(`agents.typesafe.${k}`)}
      value={hs.typesafe?.[k] ?? ''}
      save={(v) => s.go(() => setHost({ typesafe: { [k]: v || null } }))}
      placeholder={placeholder}
      className="mono"
      name={`typesafe-${k}`}
    />
  )
  return (
    <Sec
      id="signin"
      title={t('agents.signin')}
      head={
        <>
          <span className={`badge ${CHIP_CLASS[chip]}`}>{t(`agents.chip.${chip}`)}</span>
          <span className="dim small mono">{hs.typesafe?.model ?? TYPESAFE_MODEL}</span>
          <span className="grow" />
          <Mark s={sign} />
          <Mark s={s} />
        </>
      }
    >
      <KeyField
        name={TYPESAFE_KEY}
        envVar={TYPESAFE_KEY}
        secrets={secrets}
        used={set}
        save={(v) => save(v)}
      />
      {names.length ? (
        <div className="field">
          <span>{t('agents.typesafe.model')}</span>
          <Chip
            name="typesafe-model"
            value={model}
            options={[
              { value: '', label: `${t('common.default')} · ${TYPESAFE_MODEL}` },
              ...(model && !names.includes(model) ? [model] : []).concat(names).map((m) => ({ value: m, label: m })),
            ]}
            onChange={(v) => void s.go(() => setHost({ typesafe: { model: v || null } }))}
          />
        </div>
      ) : (
        <>
          {field('model', TYPESAFE_MODEL)}
          {listFail && <small className="dim">{t('agents.typesafe.modelsFailed', { error: listFail })}</small>}
        </>
      )}
      {field('url', TYPESAFE_URL)}
      <small className="dim">{t('agents.typesafe.note')}</small>
      <Err e={sign.err || s.err} />
    </Sec>
  )
}

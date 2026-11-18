/** @jsxImportSource react */
// Settings › Agents: a tab per agent (and gh, and TypeSafe: the factory's decision model): its sign-in (CLI login or an
// API key kept as a hostd secret behind a ${secret:NAME} env reference), every host's install and login, then the
// picked host's plan usage, defaults, proxy and paths, and the agent's own env. The loadout is app-wide (models.tsx).
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { AGENT_TRAITS, isAgent } from '../agents.ts'
import type { Installable } from '../client/install.ts'
import type { Slot } from '../client/models.ts'
import { canLogout, loginCmd, loginName, logoutCmd, type LoginKind } from '../client/native.ts'
import { getVersion, loadUpdates, msg, state, subscribe } from '../client/store.ts'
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
  type HostSettings,
  type HostStatus,
  type Result,
  type ToolStatus,
} from '../protocol.ts'
import { load, peek, slotsFor } from './models.tsx'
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

// API-key sign-in: the env name the agent reads and the hostd secret that holds the key. codex: app-server
// reads neither CODEX_API_KEY nor OPENAI_API_KEY (account/read stays empty with either), and logging in with a
// key would replace the host's ChatGPT login in ~/.codex/auth.json, so codex has no API-key mode.
export const API_KEY: Partial<Record<AgentKind, { env: string; secret: string }>> = {
  claude: { env: 'ANTHROPIC_API_KEY', secret: 'CLAUDE_API_KEY' },
}
// OpenCode reads provider keys from env; each is a secret named OPENCODE_<VAR>.
const PROVIDER_KEYS = ['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY']
const ref = (name: string) => `\${secret:${name}}`
const apiMode = (a: AgentKind, hs: HostSettings | null | undefined) =>
  !!API_KEY[a] && hs?.agents?.[a]?.env?.[API_KEY[a]!.env] === ref(API_KEY[a]!.secret)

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

// A missing tool's Install (or an opencode v1's upgrade): a terminal tab on the host running its method (client/install.ts).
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
// A newer version of an installed tool (tool.updates, asked when the page opens): its update in a terminal tab, the way
// the tool was installed (client/install.ts updateCmd).
export function UpdateButton({
  tool,
  host,
  x,
  install,
}: {
  tool: Installable
  host: string
  x: ToolStatus | null | undefined
  install: (t: Installable, up?: { via?: ToolStatus['via'] }) => void
}) {
  useSyncExternalStore(subscribe, getVersion)
  const version = state.updates.get(host)?.latest[tool]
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
      {t('install.update', { version })}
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

// A new chat's model, by name: the loadout's slot wins, then the host's setting, then the CLI's own default.
export function defaultModel(list: ReturnType<typeof peek>, slot: Slot | undefined, cur: AgentSettings) {
  const id = slot?.model ?? cur.model ?? list?.models.find((m) => m.isDefault)?.id
  return list?.models.find((x) => x.id === id)?.name ?? id
}

type AgentTab = AgentKind | 'gh' | 'typesafe'
const TABS: AgentTab[] = [...AGENTS, 'gh', 'typesafe']
type Chip = 'unknown' | 'offline' | 'keySet' | 'noKey'
const CHIP_CLASS: Record<Chip, string> = { unknown: '', offline: '', keySet: 'ok', noKey: 'warn' }
const shortVersion = (v?: string | null) => v?.match(/\d+(\.\d+)+/)?.[0] ?? v ?? ''

// An agent's tab under its hosts table, for the host picked in the head: its sign-in choice, usage, defaults, paths
// and env. A fieldset disables them while the host is offline.
function AgentBody({
  client,
  h,
  a,
  hs,
  st,
  setHost,
  reloadSettings,
  file,
  model,
}: {
  client: Client
  h: HostState
  a: AgentKind
  hs: HostSettings
  st: HostStatus | null
  setHost: (p: unknown) => Promise<unknown>
  reloadSettings: () => void
  file?: ReactNode
  model?: string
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
  const api = apiMode(a, hs)
  const [want, setWant] = useState<'cli' | 'api' | null>(null)
  const mode = want ?? (api ? 'api' : 'cli')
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
    })
  const envSet =
    (k: string, sv = adv) =>
    (v: string) =>
      sv.go(() => setHost({ agents: { [a]: { env: { [k]: v || null } } } }).then(() => inDraft(k, v || null)))
  const toCli = () => (setWant('cli'), api && key(API_KEY[a]!.env, API_KEY[a]!.secret)(undefined, false))
  const envRows = draft ?? rowsOf(cur.env)
  const envPatch = patch(cur.env, objOf(envRows))
  const a2 = ADV[a]
  const traits = AGENT_TRAITS[a]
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
      {(traits.apiChoice || traits.providers || auth?.warning)
        && local(
          <Sec
            id="signin"
            title={t('agents.signin')}
            head={
              <>
                <span className="grow" />
                <Mark s={sign} />
              </>
            }
          >
            {traits.apiChoice && (
              <div
                className="auth-cards"
                role="radiogroup"
                aria-label={t('agents.signin')}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === 'cli'}
                  className={`auth-card${mode === 'cli' ? ' on' : ''}`}
                  onClick={toCli}
                  disabled={sign.busy}
                >
                  <Icon
                    name="terminal"
                    size={18}
                  />
                  <b>{t('agents.cli')}</b>
                  {mode === 'cli' && (
                    <span className="tick">
                      <Icon name="check" />
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === 'api'}
                  className={`auth-card${mode === 'api' ? ' on' : ''}`}
                  disabled={!API_KEY[a] || sign.busy}
                  title={API_KEY[a] ? undefined : t('agents.apiNoKey')}
                  onClick={() => setWant('api')}
                >
                  <Icon
                    name="key"
                    size={18}
                  />
                  <b>{t('agents.api')}</b>
                  {mode === 'api' && (
                    <span className="tick">
                      <Icon name="check" />
                    </span>
                  )}
                </button>
              </div>
            )}
            {traits.apiChoice && !API_KEY[a] && <small className="dim">{t('agents.apiNoKey')}</small>}
            {mode === 'api' && API_KEY[a] ? (
              <KeyField
                name={API_KEY[a]!.secret}
                envVar={API_KEY[a]!.env}
                secrets={secrets}
                used={api}
                save={key(API_KEY[a]!.env, API_KEY[a]!.secret)}
              />
            ) : (
              <>
                {traits.providers && (
                  <div className="field-block">
                    <b>{t('agents.providerKeys')}</b>
                    <small className="dim">{t('agents.providerKeysNote')}</small>
                    {PROVIDER_KEYS.map((v) => (
                      <KeyField
                        key={v}
                        name={`OPENCODE_${v}`}
                        envVar={v}
                        secrets={secrets}
                        used={cur.env?.[v] === ref(`OPENCODE_${v}`)}
                        save={key(v, `OPENCODE_${v}`)}
                      />
                    ))}
                    <small className="dim">{t('agents.providersLogin')}</small>
                  </div>
                )}
                {auth?.warning && <div className="banner warn">{auth.warning}</div>}
              </>
            )}
            <Err e={sign.err} />
          </Sec>,
        )}
      {local(
        <>
          <Usage
            usage={usage}
            a={a}
            connected={h.connected && !!tool}
            api={api}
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
          {model && (
            <Row
              id="model"
              title={t('agents.model')}
              desc={t('agents.modelHint')}
            >
              <span className="dim">{model}</span>
            </Row>
          )}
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
}
// One host in a tool's hosts table: its state, version, sign-in and account (the CLI's detail), and Run login,
// Install or Update, Refresh (hostd asks each CLI's status command again: versions and sign-in, no model call, no
// tokens). Offline: dimmed, no actions.
function HostRow({ id, h, st, err, recheck, login, logout, install }: HostRowProps) {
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
  const detail = tool && (id === 'gh' || auth?.auth !== 'ok') ? auth?.detail : ''
  const run = (
    // the bare command; its path in the tooltip
    <button
      title={t('settings.hosts.loginTip', { host: h.name, command: loginCmd(id, tool?.path).join(' ') })}
      onClick={() => login()}
    >
      <Icon
        name="play"
        size={10}
      />{' '}
      {id === 'gh' ? t('menu.login', { agent: 'GitHub' }) : t('agents.run', { command: loginCmd(id).join(' ') })}
    </button>
  )
  return (
    <tr
      className={h.connected ? undefined : 'off'}
      data-host={h.name}
    >
      <td>
        <span className={`dot ${dot}`} /> <span className="mono">{h.name}</span>
      </td>
      <td
        className="mono"
        title={tool?.version ?? undefined}
      >
        {shortVersion(tool?.version)}
      </td>
      <td>
        {status}
        {detail && <small className="dim"> {detail}</small>}
      </td>
      <td>
        {auth?.info
          ?.filter(([k]) => k !== 'version')
          .map(([k, v]) => (
            <div key={k}>
              <span className="dim">{t(`agents.info.${k}` as MsgKey)}:</span> {v}
            </div>
          ))}
      </td>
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
                  {id !== 'gh' && AGENT_TRAITS[id].deviceLogin && h.name !== 'local' ? ( // a remote one can log in with a device code too
                    <span className="split">
                      {run}
                      <MenuButton
                        label={t('agents.loginMenu')}
                        items={() => [
                          {
                            label: t('menu.loginDevice'),
                            hint: loginCmd(id, undefined, true).join(' '),
                            act: () => login(true),
                          },
                        ]}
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
                  {auth?.auth === 'ok' && canLogout(id) && (
                    <button
                      title={t('settings.hosts.loginTip', {
                        host: h.name,
                        command: logoutCmd(id, tool?.path).join(' '),
                      })}
                      onClick={logout}
                    >
                      {t('menu.logout', { agent: loginName(id) })}
                    </button>
                  )}
                  <UpdateButton
                    tool={id}
                    host={h.name}
                    x={tool}
                    install={install}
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
}: {
  id: AgentKind | 'gh'
  hosts: HostState[]
  sts: Record<string, Known>
  recheck: (host: string) => void
  login: (host: string, device?: boolean) => void
  logout: (host: string) => void
  install: (host: string, t: Installable, up?: { via?: ToolStatus['via'] }) => void
}) {
  return (
    <Sec
      id="hosts"
      title={t('agents.hosts')}
    >
      <table className="table agent-hosts">
        <thead>
          <tr>
            <th>{t('agents.col.host')}</th>
            <th>{t('agents.info.version')}</th>
            <th>{t('agents.signin')}</th>
            <th>{t('agents.info.account')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {hosts.map((o) => (
            <HostRow
              key={o.name}
              id={id}
              h={o}
              st={sts[o.name]?.st ?? null}
              err={sts[o.name]?.err ?? ''}
              recheck={() => recheck(o.name)}
              login={(device) => login(o.name, device)}
              logout={() => logout(o.name)}
              install={(x, up) => install(o.name, x, up)}
            />
          ))}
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

// Settings › Agents: plan and style for the picked host, then a tab per agent, gh and TypeSafe. An agent's or gh's tab
// lists every host; a tool installed on no host it knows has its tab dimmed.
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
}: {
  client: Client
  h: HostState
  agent: AgentTab
  setAgent: (a: AgentTab) => void
  login: (host: string, a: LoginKind, device?: boolean) => void
  logout: (host: string, a: LoginKind) => void
  install: (host: string, t: Installable, up?: { via?: ToolStatus['via'] }) => void
  openFile: (path: string) => void
  fileItems: (path: string) => MenuItems
}) {
  useSyncExternalStore(subscribe, getVersion)
  const host = h.name
  const { hs: got, err, setHost, reload, loading } = useHostSettings(client, h)
  const hs = got ?? {}
  const planS = useSave(),
    styleS = useSave()
  // Every host's status, for every tab: asked when the page opens and when the host (re)connects, the cached answer
  // (useStatus's); Refresh asks it fresh. Its tools' updates once a page, when it is first connected.
  const [sts, setSts] = useState<Record<string, Known>>({})
  const asked = useRef(new Map<string, boolean>()),
    updated = useRef(new Set<string>())
  const ask = (n: string, refresh = false) =>
    remember(`${n}/status`, client.call(n, 'host.status', refresh ? { refresh } : {})).then(
      (x) => setSts((o) => ({ ...o, [n]: { st: x, err: '' } })),
      (e) => setSts((o) => ({ ...o, [n]: { st: null, err: msg(e) } })),
    )
  const links = state.hosts.map((o) => `${o.name}:${o.connected}`).join()
  useEffect(() => {
    for (const o of state.hosts) {
      if (asked.current.get(o.name) !== o.connected) (asked.current.set(o.name, o.connected), void ask(o.name))
      if (o.connected && !updated.current.has(o.name)) (updated.current.add(o.name), void loadUpdates(client, o.name))
    }
  }, [links])
  const st = sts[host]?.st ?? null,
    stErr = sts[host]?.err ?? ''
  // A tool on no host whose status is known dims its tab.
  const known = state.hosts.flatMap((o) => sts[o.name]?.st ?? [])
  const off = (x: AgentTab) => x !== 'typesafe' && known.length > 0 && known.every((x2) => !x2.tools[x])
  useEffect(
    () => void (h.connected && AGENTS.forEach((a) => st?.tools[a] && load((...x) => client.call(...x), host, a))),
    [host, h.connected, st],
  )
  const fileOf = (a: AgentKind) => {
    const file = st?.agents[a].configFile
    return (
      file && (
        <Row
          id="file"
          title={t('agents.settingsFile')}
          desc={t('agents.settingsFileHint')}
          hint={file}
        >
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
        </Row>
      )
    )
  }
  const table = (id: AgentKind | 'gh') => (
    <HostsTable
      id={id}
      hosts={state.hosts}
      sts={sts}
      recheck={(n) => void ask(n, true)}
      login={(on, device) => login(on, id, device)}
      logout={(on) => logout(on, id)}
      install={install}
    />
  )
  return (
    <>
      <Err e={h.connected ? err || stErr : ''} />{' '}
      {/* offline: "is disconnected", which the screen's banner says with why */}
      <fieldset
        className="host-page"
        disabled={!h.connected}
      >
        <Row
          id="plan"
          title={t('settings.plan')}
          desc={t('settings.planHint')}
          mark={<Mark s={planS} />}
        >
          <Switch
            name="plan"
            aria-label={t('settings.plan')}
            checked={hs.plan ?? true}
            disabled={!got}
            onChange={(e) => planS.go(() => setHost({ plan: e.target.checked ? null : false }))}
          />
        </Row>
        <Err e={planS.err} />
        <Row
          id="style"
          title={t('settings.style')}
          desc={t('settings.styleHint')}
          mark={<Mark s={styleS} />}
        >
          <Seg
            name="style"
            label={t('settings.style')}
            value={hs.style ?? 'askrubberduck'}
            onChange={(v) => styleS.go(() => setHost({ style: v === 'askrubberduck' ? null : v }))}
            options={STYLES.map((v) => ({
              value: v,
              label: t(`settings.style.${v}`),
              title: t(`settings.style.${v}Hint`),
              disabled: !got,
            }))}
          />
        </Row>
        <Err e={styleS.err} />
      </fieldset>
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
              <TabLabel
                client={client}
                host={host}
                a={x}
              />
            ) : x === 'gh' ? (
              'GitHub'
            ) : (
              'TypeSafe'
            )}
          </Tab>
        ))}
      </Tabs>
      {agent === 'typesafe' ? (
        <fieldset
          className="host-page"
          disabled={!h.connected}
        >
          <TypeSafe
            client={client}
            h={h}
            hs={hs}
            setHost={setHost}
          />
        </fieldset>
      ) : (
        table(agent)
      )}
      {isAgent(agent)
        && (loading ? (
          <div className="dim">{t('common.loading')}</div>
        ) : (
          <AgentBody
            key={`${host}/${agent}`}
            client={client}
            h={h}
            a={agent}
            hs={hs}
            st={st}
            setHost={setHost}
            reloadSettings={reload}
            file={fileOf(agent)}
            model={defaultModel(peek(host, agent), slotsFor(agent)[0], hs.agents?.[agent] ?? {})}
          />
        ))}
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

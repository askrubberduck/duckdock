/** @jsxImportSource react */
// Every host's install and login of an agent or a forge CLI: the table and its rows.
import { type ReactNode } from 'react'

import { acpAuth, acpSettings, catalogOf } from '../../client/agents/acp.ts'
import { allows, deviceRow } from '../../client/agents/login.ts'
import { canLogout, loginAuth, loginCmd, loginName, logoutCmd, type LoginKind } from '../../client/agents/native.ts'
import { useSlowTick } from '../../client/clock.ts'
import { ago } from '../../client/format.ts'
import { installOf, installKey, toInstall } from '../../client/installs/installs.ts'
import { agentHostLook, hostLook, signInLook } from '../../client/look.ts'
import { peekModels } from '../../client/scope.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Updatable } from '../../install-cmd.ts'
import {
  type AcpId,
  type AgentAuth,
  type HostStatus,
  type ToolStatus,
  isAcpId,
  isForgeCli,
  toolOn,
} from '../../protocol.ts'
import type { Known } from '../hooks/use-host-statuses.ts'
import { Err, Sec, useSave } from '../settings/kit.tsx'
import { Icon } from '../ui/icons.tsx'
import { List, ListRow, ListStatus } from '../ui/list.tsx'
import { MenuButton } from '../ui/menu.tsx'
import { Version } from '../ui/version.tsx'

// grok's brew build names its public release after its own number: "grok 2.0.21 (…, public 1.0.112)".
const shortVersion = (v: string) => /public (\d+(?:\.\d+)+)/.exec(v)?.[1] ?? /\d+(?:\.\d+)+/.exec(v)?.[0] ?? v

// What a row says of the agent there: its program, its sign-in; one over ACP says that in its models' listing.
const toolAt = (st: HostStatus | null | undefined, id: LoginKind | AcpId) => (st ? toolOn(st, id) : undefined)
const authAt = (h: HostState, st: HostStatus | null | undefined, id: LoginKind | AcpId) =>
  !isAcpId(id) ? loginAuth(st, id) : st && acpSettings(h.name, id) ? acpAuth(h.name, id) : undefined

type HostRowProps = {
  id: LoginKind | AcpId
  h: HostState
  known?: Known
  recheck: () => void
  login: (device?: boolean) => void
  logout: () => void
  install: (t: Updatable, up?: { via?: ToolStatus['via'] }) => void
}
type AgentHostProps = HostRowProps & {
  detail?: ReactNode
  setOn?: (on: boolean) => Promise<unknown> // an agent's: gh has none
}

// The command that a "Log in" runs; undefined: an agent over ACP that waits for none.
export function loginTip(host: string, id: LoginKind | AcpId, tool: ToolStatus | null | undefined) {
  const command = isAcpId(id) ? peekModels(host, id)?.login : loginCmd(id, tool?.path)
  return command && t('settings.hosts.loginTip', { host, command: command.join(' ') })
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
  const tip = loginTip(h.name, id, tool)
  if (!tip) return null
  const run = (
    <button
      className="btn"
      type="button"
      title={tip}
      onClick={() => login()}
    >
      {t('agents.login')}
    </button>
  )
  if (isAcpId(id)) return run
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
  const tool = toolAt(known?.st, id)
  // one over ACP goes there only from the catalog
  const mine = isAcpId(id) && !tool && !catalogOf(h.name, id)?.by && !installOf(installKey(h.name, id))
  if (h.connected && known?.st && !known.err && !mine)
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
  const auth = authAt(h, known?.st, id)
  const on = !auth?.off
  const tool = toolAt(known?.st, id)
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
            <p className="muted agent-host-effect">
              {t(isAcpId(id) ? 'acp.onTip' : 'agents.onTip', { agent: loginName(id), host: h.name })}
            </p>
          )}
          <Err e={save.err || known?.err || (isAcpId(id) && auth?.auth === 'unknown' && auth.detail) || ''} />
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
  const auth = authAt(h, known?.st, id)
  const tool = toolAt(known?.st, id)
  const found = known?.st && !tool ? 'absent' : toInstall(id, tool) ? 'old' : 'ok'
  const { login: needsLogin, ...look } = agentHostLook(h, auth, found, known?.err ?? '')
  const signIn = isAcpId(id)
    ? { method: undefined, who: auth?.auth === 'ok' && t('agents.status.ok'), tip: auth?.detail }
    : signInLook(id, auth)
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
            title={loginTip(h.name, id, tool)}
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
  id: LoginKind | AcpId
  hosts: HostState[]
  sts: Record<string, Known>
  recheck: (host: string) => void
  login: (host: string, device?: boolean) => void
  logout: (host: string) => void
  install: (host: string, t: Updatable, up?: { via?: ToolStatus['via'] }) => void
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

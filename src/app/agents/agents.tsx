/** @jsxImportSource react */
// Settings › Agents: a tab per agent (and TypeSafe: a decision model): its sign-in (CLI login, an
// API key kept as a hostd secret behind a ${secret:NAME} env reference, or opencode's providers), every host's install
// and login, then the picked host's plan usage, defaults, proxy and paths, and the agent's own env. The loadout is
// app-wide (agents/models.tsx).
import { useEffect, useState } from 'react'

import { AGENT_TRAITS, isAgent } from '../../agents.ts'
import { acpAll, acpSettings } from '../../client/agents/acp.ts'
import { type LoginKind } from '../../client/agents/native.ts'
import { AGENT_NAME, agentName, TYPESAFE_NAME } from '../../client/look.ts'
import {
  loadModels,
  loadUpdates,
  needSettings,
  readHost,
  readModels,
  readSettings,
  useDomainValue,
} from '../../client/scope.ts'
import { connectedHosts, state } from '../../client/store.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Updatable } from '../../install-cmd.ts'
import {
  type AcpId,
  AGENTS,
  type AgentId,
  defaultPermissionOf,
  STYLES,
  type AgentKind,
  type DockSettings,
  type HostStatus,
  isAcpId,
  planOn,
  steersOn,
  toolOn,
  type ToolStatus,
  STYLE_DEFAULT,
} from '../../protocol.ts'
import { useHostStatuses } from '../hooks/use-host-statuses.ts'
import { useHostSettings } from '../settings/host.tsx'
import { Err, Mark, Row, Sec, useSave } from '../settings/kit.tsx'
import { isRemote } from '../tauri.ts'
import { AgentGlyph, Icon } from '../ui/icons.tsx'
import { MenuButton, Seg, type MenuItems } from '../ui/menu.tsx'
import { Loading, Tab, Tabs } from '../ui/ui.tsx'
import { AcpBody, AddAgent } from './acp.tsx'
import { AgentBody, channels, limitModes, permissions } from './body.tsx'
import { HostsTable } from './hosts.tsx'
import { TypeSafeHosts } from './typesafe.tsx'

export type AgentTab = AgentId | 'typesafe' | 'all' // all: what holds for every agent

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
  if (!hs)
    return err ? (
      <Err
        e={err}
        retry={reload}
      />
    ) : (
      <Loading on />
    )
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

// An agent's settings of every host (the app layer): its default permission and its update channel.
function EveryHost({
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
  const s = useSave(),
    permS = useSave()
  return (
    <Sec
      id="all-hosts"
      title={t('settings.allHosts')}
    >
      <fieldset
        className="host-page"
        disabled={off}
      >
        <Row
          id="permission"
          title={t('settings.agents.defaultPermission')}
          desc={t('agents.permissionHint')}
          mark={<Mark s={permS} />}
        >
          <Seg
            name={`${agent}-permission-all`}
            label={t('settings.agents.defaultPermission')}
            value={defaultPermissionOf(dock, undefined, agent, false)}
            onChange={(p) =>
              permS.go(() => saveDock({ agents: { [agent]: { defaultPermission: p === 'bypass' ? null : p } } }))
            }
            options={permissions()}
          />
        </Row>
        <Err e={permS.err} />
        {AGENT_TRAITS[agent].channel && (
          <>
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
          </>
        )}
      </fieldset>
    </Sec>
  )
}

// Settings › Agents: a tab for what holds for every agent (the app layer, dock.json), then one for each agent and
// TypeSafe. An agent's tab lists every host; a click on a row opens that host's sections under it, one host at a time.
// TypeSafe lists every host too. A tool on no host, or an agent off on all of them, dims its tab.
export function AgentsPage({
  client,
  h,
  agent: picked,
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
  login: (host: string, a: LoginKind | AcpId, device?: boolean, target?: string) => void
  logout: (host: string, a: LoginKind, target?: string) => void
  install: (host: string, t: Updatable, up?: { via?: ToolStatus['via'] }) => void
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
    x !== 'typesafe'
    && x !== 'all'
    && known.length > 0
    && known.every((o) => !toolOn(o, x) || (isAgent(x) && o.agents[x].off))
  // The agents over ACP: their names and commands are in each host's settings, their sign-in in their models' listing.
  const acp = useDomainValue('hosts', acpAll)
  const agent = isAcpId(picked) && !acp.includes(picked) ? 'claude' : picked // removed from the last host
  const [adding, setAdding] = useState(false)
  const ups = connectedHosts()
  useEffect(() => ups.forEach((n) => needSettings(client.call, n)), [ups.join()])
  useEffect(() => {
    if (!isAcpId(agent)) return
    for (const n of ups) {
      if (acpSettings(n, agent)) loadModels(client.call, n, agent)
      else void readHost(client.call, n, 'catalog').catch(() => {}) // whether it can go there
    }
  }, [agent, ups.map((n) => `${n}:${isAcpId(agent) && !!acpSettings(n, agent)}`).join()])
  useEffect(
    () => void (h.connected && AGENTS.forEach((a) => st?.tools[a] && loadModels((...x) => client.call(...x), host, a))),
    [host, h.connected, st],
  )
  const recheck = (n: string, a: AgentId) => {
    if (isAcpId(a)) void readModels(client.call, n, a).catch(() => {})
    void ask(n, true)
  }
  const table = (id: AgentId) => (
    <HostsTable
      id={id}
      hosts={state.hosts}
      sts={sts}
      recheck={(n) => recheck(n, id)}
      login={(on, device) => login(on, id, device)}
      logout={(on) => isAcpId(id) || logout(on, id)}
      install={install}
      open={open}
      setOpen={(n) => guard(() => setOpen(n ?? null))}
      detail={(o) =>
        isAcpId(id) ? (
          <AcpBody
            key={`${o.name}/${id}`}
            client={client}
            h={o}
            a={id}
            dock={dockBad ? undefined : dock}
            recheck={() => recheck(o.name, id)}
          />
        ) : (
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
        )
      }
      setOn={(n, on) =>
        client
          .call(n, 'settings.setHost', { patch: { agents: { [id]: { off: on ? null : true } } } })
          .then(() => Promise.all([readSettings(client.call, n), ask(n, true)]))
      }
    />
  )
  return (
    <>
      <Tabs>
        {['all' as const, ...AGENTS, ...acp, 'typesafe' as const].map((x) => (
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
            ) : isAcpId(x) ? (
              agentName(x)
            ) : x === 'all' ? (
              t('settings.allAgents')
            ) : (
              TYPESAFE_NAME
            )}
          </Tab>
        ))}
        <button
          type="button"
          className="tab"
          title={t('acp.add')}
          onClick={() => guard(() => setAdding(true))}
        >
          <Icon
            name="plus"
            size={12}
          />{' '}
          {t('acp.addTab')} <span className="lab-tag beta">{t('settings.beta')}</span>
        </button>
      </Tabs>
      {agent === 'all' && (
        <fieldset
          className="host-page"
          disabled={!dock || dockBad}
        >
          <Sec
            id="new-chats"
            title={t('settings.newChats')}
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
          </Sec>
          <Sec
            id="in-turn"
            title={t('settings.inTurn')}
          >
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
          </Sec>
          <Sec
            id="on-screen"
            title={t('settings.onScreen')}
          >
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
          </Sec>
        </fieldset>
      )}
      {isAgent(agent) && (
        <EveryHost
          key={agent}
          client={client}
          agent={agent}
          dock={dock}
          off={!dock || dockBad}
          saveDock={saveDock}
        />
      )}
      {agent === 'all' ? null : agent === 'typesafe' ? (
        <TypeSafeHosts
          client={client}
          open={open}
          setOpen={(n) => guard(() => setOpen(n ?? null))}
        />
      ) : (
        table(agent)
      )}
      {adding && (
        <AddAgent
          client={client}
          host={host}
          sts={sts}
          added={setAgent}
          close={() => setAdding(false)}
        />
      )}
    </>
  )
}

/** @jsxImportSource react */
// The composer under the chat (or All changes): a new chat's with its agent, model and permission, or the chat's;
// and the missing-agent banner over it.
import { Fragment, type Dispatch, type SetStateAction, useContext } from 'react'

import { canSteerQueued, permissionFixed, steersNow, traitsOf, isAgent } from '../../agents.ts'
import { otherAgent, rereadNote } from '../../client/agents/models.ts'
import { callable, talkPlaceholder } from '../../client/bots/helpers.ts'
import type { BoxPick } from '../../client/box/box.ts'
import { fromChat, type Handoff } from '../../client/chat/handoff.ts'
import type { Ev } from '../../client/chat/transcript.ts'
import type { PendingSend } from '../../client/domains/composer.ts'
import { installing, installKey, installOf } from '../../client/installs/installs.ts'
import { mcpName, mcpText, agentName } from '../../client/look.ts'
import { notify, run } from '../../client/notices.ts'
import { configure, permissionShown } from '../../client/pick.ts'
import { canInterrupt, ctxLevel, ctxPct, wsLabel } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { installable } from '../../install-cmd.ts'
import {
  callsBots,
  isAcpId,
  midTurn,
  type AgentId,
  type PermissionMode,
  type Project,
  type ProjectId,
} from '../../protocol.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { ToolActs } from '../acts/tools.ts'
import { loginTip } from '../agents/hosts.tsx'
import { ModelMenu, type Slot } from '../agents/models.tsx'
import type { WsClient, Row } from '../app-types.ts'
import { Talk } from '../bots/talk.tsx'
import { BoxChip, useChatBox } from '../chat/box-chip.tsx'
import { ChildrenChip, type ChildActs } from '../chat/children.tsx'
import { DraftComposer } from '../chat/composer.tsx'
import { hasReviewer, PermChip, PermLabel, planKey, type PlanPick, useHostSettingsValue } from '../chat/perm-plan.tsx'
import { QueueStrip } from '../chat/queue.tsx'
import { PlanBlock } from '../chat/rows.tsx'
import { RunningStrip } from '../chat/running.tsx'
import { useRow, useTranscript } from '../hooks/use-slice.ts'
import type { WsRow } from '../hooks/use-workspace.ts'
import { kbd } from '../keys.ts'
import type { OpenSettings, Overlay, SetDialog, SetScreen } from '../overlay.ts'
import { prefs } from '../prefs.ts'
import { ContextChip } from '../settings/usage.tsx'
import { steers } from '../shared-prefs.ts'
import { isRemote } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
type AgentMissingModel = {
  host: HostState | undefined
  bang: boolean
  sendAgent: AgentId | undefined
  missing: boolean
  signInDue: boolean // an agent over ACP that waits for a sign-in
}
type AgentMissingActions = {
  settings: OpenSettings
  install: ToolActs['install']
  login: ToolActs['login']
}
export type ComposerPaneModel = {
  client: WsClient
  overlay: Overlay | null
  phone: boolean
  perm: '' | PermissionMode
  box: BoxPick // a new chat's
  wsRow: WsRow | undefined
  project: Project | undefined
  cur: Row | undefined
  composing: boolean
  pending: Ev<'approval_request'> | undefined
  quest?: Ev<'question'>
  pendingSend?: PendingSend | null
  bang: boolean
  pickSel: Slot
  agent: AgentId
  defPerm: PermissionMode | null
  reviewer: boolean | null
  newPlan: boolean
  draftFor: string | undefined
  at: { host: HostState; project: Project } | undefined // the new chat's host and project
  projects: ProjectId[] // whose code the new chat has
  handoff: Handoff | undefined // the plan handed off to this new chat
  composer: Pick<
    Parameters<typeof DraftComposer>[0],
    | 'warn'
    | 'slash'
    | 'att'
    | 'quotes'
    | 'input'
    | 'draftFor'
    | 'send'
    | 'sendOff'
    | 'sendTip'
    | 'sending'
    | 'sentPulse'
    | 'why'
  >
}
export type ComposerPaneActions = {
  setScreen: SetScreen
  setDialog: SetDialog
  setPerm: Dispatch<SetStateAction<'' | PermissionMode>>
  setBox: (p: BoxPick) => void
  setPlan: Dispatch<SetStateAction<PlanPick>>
  setSel: Dispatch<SetStateAction<Slot | null>>
  call: WsClient['call']
  chatPlan: (on: boolean) => Promise<unknown> | undefined
  setHandoff: (k: string | undefined, h: null) => void
  setText: (v: string) => void // the draft's
  chatSel: ChatActs['chatSel']
  switchModel: ChatActs['switchModel']
  interrupt: ChatActs['interrupt']
  histKey: ChatActs['histKey']
  stopKey: ChatActs['stopKey']
  queueAct: ChatActs['queueAct']
  settings: OpenSettings
  mcpLogin: ToolActs['mcpLogin']
  login: ToolActs['login']
  children?: ChildActs // the open chat's children chip (a child's composer has none)
}

export const agentMissing = (
  { host, bang, sendAgent, missing, signInDue }: AgentMissingModel,
  { settings, install, login }: AgentMissingActions,
) =>
  (missing || signInDue)
  && !bang
  && host
  && sendAgent && (
    <div
      className="banner warn agent-missing"
      role="alert"
    >
      <span className="grow">
        {t(missing ? 'chat.agentMissing' : 'loadout.notSignedIn', { agent: agentName(sendAgent), host: host.name })}
      </span>
      {signInDue && isAcpId(sendAgent) && !isRemote && (
        <button
          className="btn"
          title={loginTip(host.name, sendAgent, undefined)}
          onClick={() => void login(host.name, sendAgent)}
        >
          {t('agents.login')}
        </button>
      )}
      {missing
        && isAgent(sendAgent)
        && installable(sendAgent)
        && (installing(installKey(host.name, sendAgent)) ? (
          <button
            className="btn"
            disabled
          >
            <span
              className="spin"
              aria-hidden
            />{' '}
            {(() => {
              const x = installOf(installKey(host.name, sendAgent))
              return t(x?.queued ? 'install.queued' : x?.terminal ? 'install.terminal' : 'install.installing')
            })()}
          </button>
        ) : (
          <button
            className="btn"
            onClick={() => install(host.name, sendAgent)}
          >
            {t('install.button')}
          </button>
        ))}
      <button
        className="link"
        onClick={() => settings('agents', { host: host.name, agent: sendAgent })}
      >
        {t('chat.agentSettings')}
      </button>
    </div>
  )

// The composer: a new chat's or the chat's, under the chat or All changes.
export const composerOf = (m: ComposerPaneModel, a: ComposerPaneActions) => {
  const { client, overlay, phone, perm, wsRow, cur, composing } = m,
    { pickSel, agent, defPerm, reviewer, newPlan, draftFor, handoff, composer, at } = m
  const { setDialog, setPerm, setPlan, setSel, call, setHandoff, settings } = a
  const planMode = traitsOf(agent).plan && !handoff
  return composing && at ? (
    <DraftComposer
      {...composer}
      rows={phone ? 1 : 2}
      strip={
        handoff && (
          <PlanBlock
            at="p:0"
            from={fromChat(handoff.title)}
            plan={handoff.plan}
            cancel={composer.sending ? undefined : () => setHandoff(draftFor, null)}
          />
        )
      }
      bare={!!handoff || !wsRow} // the New workspace screen: no text makes the workspace alone
      placeholder={
        handoff
          ? t('ap.planComment')
          : t(phone ? 'chat.whatToDoPhone' : 'chat.whatToDo', { name: wsRow ? wsLabel(wsRow.ws) : at.project.name })
      }
      mode={planMode && newPlan ? 'plan' : undefined}
      // the first chat ever: say once what the default means and where it changes
      plan={planMode ? { on: newPlan, set: (on) => setPlan(on ? 'on' : 'off') } : undefined}
      onKey={(e) => planMode && planKey(e, () => setPlan(newPlan ? 'off' : 'on'))}
      note={
        (perm || defPerm) === 'auto' && reviewer === false ? (
          <div className="dock-note">{t('chat.autoNoReviewer')}</div>
        ) : (
          !prefs().bypassNoted
          && (perm || defPerm) === 'bypass' && <div className="dock-note">{t('chat.bypassFirst')}</div>
        )
      }
      chips={
        <>
          <PermChip
            value={perm}
            set={setPerm}
            def={defPerm}
            reviewer={reviewer}
          />
          <BoxChip
            call={call}
            source={at.host.name}
            pick={m.box}
            set={a.setBox}
            agent={pickSel.agent}
            projects={m.projects}
          />
        </>
      }
      model={
        <ModelMenu
          call={call}
          host={at.host.name}
          project={at.project.id}
          value={pickSel}
          set={setSel}
          editLoadout={() => settings('models')}
        />
      }
      ring={
        <ContextChip
          client={client}
          host={at.host.name}
          agent={pickSel.agent}
          open={overlay?.k === 'usage'}
          setOpen={(o) => setDialog(o ? { k: 'usage' } : null)}
          keyHint={kbd('u')!}
          details={() => settings('agents', { host: at.host.name, agent: pickSel.agent })}
        />
      }
    />
  ) : cur ? (
    <ChatComposer
      m={m}
      a={a}
      row={cur}
    />
  ) : null
}

// The open chat's permission, changed in place.
function ChatPerm({ call, row: { host, session: s } }: { call: WsClient['call']; row: Row }) {
  const reviewer = hasReviewer(useHostSettingsValue(call, host.name, null))
  // a paired device changes no bot (serve)
  if (permissionFixed({ ...s, resuming: !!s.limit?.resuming }) || (s.talk && isRemote))
    return <PermLabel mode={s.permission} />
  return (
    <PermChip
      value={permissionShown(host.name, s)}
      set={(permission) => permission && void run(configure(call, host.name, s, { permission }))}
      reviewer={reviewer}
      nextTurn={traitsOf(s.agent).narrowsNextTurn && s.permission === 'bypass' && midTurn(s.status)}
    />
  )
}

// The chat's composer: it reads the chat's transcript (held, the cost, a running shell's Stop) and its row (the
// suggestion, the context) itself, so a reply re-renders it, not App.
function ChatComposer({ m, a, row }: { m: ComposerPaneModel; a: ComposerPaneActions; row: Row }) {
  const { client, overlay, phone, project, pending, pendingSend, bang, composer } = m
  const {
    setScreen,
    setDialog,
    call,
    chatPlan,
    chatSel,
    switchModel,
    interrupt,
    histKey,
    stopKey,
    queueAct,
    settings,
    mcpLogin,
    setText,
  } = a
  const { events, lastHeld, cost, used } = useTranscript(row.key)
  const cur = { ...row, session: useRow(row.key) ?? row.session }
  const box = useChatBox(call, cur.host.name, cur.session)
  const held = !pending ? lastHeld : undefined
  const isBusy = midTurn(cur.session.status),
    bot = useContext(Talk)?.row,
    talk = !!cur.session.talk // a bot's: a pick of a model or rights changes the bot
  // hostd's queue: Enter steers into the running turn, else it queues behind the turn (or the queue)
  const now = steersNow(steers(), cur.session, cur.session.queue?.filter((q) => !q.sending).length ?? 0)
  const ctx = cur.session.context,
    pct = ctx ? ctxPct(ctx) : undefined
  return (
    <DraftComposer
      {...composer}
      ctxPct={pct}
      ctxLevel={pct !== undefined ? ctxLevel(pct) : undefined}
      sendTip={composer.sendTip ?? (isBusy ? t(now ? 'queue.steer' : 'queue.sendTip') : undefined)}
      rows={phone ? 1 : 2}
      placeholder={
        talk
          ? talkPlaceholder(bot)
          : phone
            ? t('chat.placeholderPhone')
            : isBusy
              ? t(now ? 'queue.placeholderNow' : 'queue.placeholder')
              : cur.session.suggestion
                ? t('chat.suggestion', { text: cur.session.suggestion })
                : cur.session.plan
                  ? t('chat.planPlaceholder', { agent: agentName(cur.session.agent) })
                  : t(
                      callsBots(cur.session) && callable(cur.host.name, cur.session.workspace.projectId).length
                        ? 'helper.callHint'
                        : 'chat.placeholder',
                    )
      }
      mode={bang ? 'shell' : cur.session.plan ? 'plan' : undefined}
      plan={!talk && traitsOf(cur.session.agent).plan ? { on: !!cur.session.plan, set: chatPlan } : undefined}
      strip={
        <>
          {cur.session.newSettings && <div className="strip-note trunc">{t('chat.newSettings')}</div>}
          {box.strip}
          {!!cur.session.mcp?.length && (
            <div className="strip-note warn wrap">
              {'MCP: '}
              {cur.session.mcp.map((x, i) => (
                <Fragment key={x.name}>
                  {i > 0 && ', '}
                  <button
                    className="link"
                    disabled={!cur.host.connected}
                    title={[
                      !cur.host.connected && t('chat.hostOffline', { host: cur.host.name }),
                      t(mcpText(x), { name: x.name }),
                      x.error,
                      cur.host.connected && t(x.state === 'auth' ? 'mcp.signIn' : 'mcp.restart'),
                    ]
                      .filter(Boolean)
                      .join('\n')}
                    onClick={() =>
                      x.state === 'auth'
                        ? void mcpLogin(cur.host.name, cur.session, x.name)
                        : void call(cur.host.name, 'session.mcpRestart', {
                            session: cur.session.id,
                            server: x.name,
                          }).catch(notify)
                    }
                  >
                    {mcpName(x)}
                  </button>
                </Fragment>
              ))}
            </div>
          )}
          <div className="tray">
            <div className="tray-head">
              {a.children && (
                <ChildrenChip
                  key={cur.key}
                  host={cur.host}
                  chat={cur.session}
                  events={events}
                  acts={a.children}
                />
              )}
              <RunningStrip
                client={client}
                host={cur.host.name}
                connected={cur.host.connected}
                session={cur.session}
              />
            </div>
          </div>
          <QueueStrip
            items={cur.session.queue ?? []}
            pending={pendingSend?.queued ? pendingSend : null}
            paused={cur.session.queuePaused}
            limited={!!cur.session.limit}
            canSteer={canSteerQueued(cur.session)}
            disabled={!cur.host.connected}
            offline={t('chat.hostOffline', { host: cur.host.name })}
            onAct={queueAct}
          />
        </>
      }
      onKey={(e) => {
        if (e.key === 'Escape' && (pending || held || m.quest)) {
          e.currentTarget.blur()
          if (m.quest) document.querySelector<HTMLElement>('.q-card button.q-opt, .q-card .q-opt input')?.focus()
          return true // y / n / a or 1-9 answer from outside the text
        }
        if (stopKey(e)) return true
        // Tab in an empty composer takes the agent's suggested next message (Session.suggestion), as in Claude Code
        const hint = cur.session.suggestion
        if (e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && hint && !e.currentTarget.value)
          return (e.preventDefault(), setText(hint), true)
        if (!talk && traitsOf(cur.session.agent).plan && planKey(e, () => chatPlan(!cur.session.plan))) return true
        histKey(e)
      }}
      chips={
        bang ? (
          <span
            className="mono ink-shell trunc"
            title={t('shell.mode')}
          >
            {m.wsRow ? `${cur.host.name} · ${m.wsRow.ws.dir}` : cur.host.name}
          </span>
        ) : (
          <>
            <ChatPerm
              call={call}
              row={cur}
            />
            {!talk && (!cur.session.readOnly || cur.session.box) && box.chip}
          </>
        )
      }
      model={
        !bang
        && !(talk && isRemote) && (
          <ModelMenu
            call={call}
            host={cur.host.name}
            project={project?.id}
            fixed={cur.session.agent}
            value={chatSel(cur)}
            set={(m) => switchModel(cur, m)}
            other={otherAgent(cur.session)}
            reread={rereadNote(cur.session)}
            editLoadout={() => settings('models')}
          />
        )
      }
      ring={
        !bang && (
          <ContextChip
            client={client}
            host={cur.host.name}
            agent={cur.session.agent}
            session={cur.session}
            cost={prefs().showCost ? cost : undefined}
            used={used}
            report={() => setScreen({ k: 'report' })}
            open={overlay?.k === 'usage'}
            setOpen={(o) => setDialog(o ? { k: 'usage' } : null)}
            keyHint={kbd('u')!}
            compact={
              isBusy ? undefined : () => run(call(cur.host.name, 'session.compact', { session: cur.session.id }))
            }
            details={() =>
              settings('agents', {
                host: cur.host.name,
                agent: cur.session.agent,
              })
            }
          />
        )
      }
      stop={
        canInterrupt(cur.key, cur.session) && (
          <button
            className="btn sm send-btn stop"
            title={`${t('cmd.interrupt')} (${kbd('.')})`}
            aria-label={t('cmd.interrupt')}
            onClick={() => interrupt()}
          >
            <Icon
              name="stop"
              size={10}
            />
          </button>
        )
      }
    />
  )
}

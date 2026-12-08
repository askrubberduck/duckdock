/** @jsxImportSource react */
// The composer under the chat (or All changes): a new chat's with its agent, model and permission, or the chat's;
// and the missing-agent banner over it.
import { Fragment, type Dispatch, type SetStateAction } from 'react'

import { AGENT_TRAITS, canSteerQueued } from '../../agents.ts'
import type { PendingSend } from '../../client/composer-domain.ts'
import type { Handoff } from '../../client/handoff.ts'
import { installing, installKey, installOf } from '../../client/installs.ts'
import { AGENT_NAME, mcpName, mcpText } from '../../client/look.ts'
import { canInterrupt, notifyError, wsLabel, type Key, run } from '../../client/store.ts'
import type { Ev } from '../../client/transcript.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { installable } from '../../install-cmd.ts'
import { midTurn, type AgentKind, type PermissionMode, type Project } from '../../protocol.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { ToolActs } from '../acts/tools.ts'
import type { WsClient, Row } from '../app-types.ts'
import type { useAttachments } from '../attach.tsx'
import { QueueStrip } from '../chat-queue.tsx'
import { PlanFrom } from '../chat-rows.tsx'
import { ChildrenChip, type ChildActs } from '../children.tsx'
import { Composer } from '../composer.tsx'
import { useRow, useTranscript } from '../hooks/use-slice.ts'
import type { WsRow } from '../hooks/use-workspace.ts'
import { kbd } from '../keys.ts'
import type { OpenSettings } from '../main.tsx'
import { ModelMenu, type Slot } from '../models.tsx'
import type { Overlay } from '../overlay.ts'
import { PermChip, planKey, type PlanPick } from '../perm-plan.tsx'
import { prefs } from '../prefs.ts'
import { RunningStrip } from '../running.tsx'
import { Icon } from '../ui/icons.tsx'
import { ContextChip } from '../usage.tsx'
type AgentMissingModel = {
  host: HostState | undefined
  bang: boolean
  sendAgent: AgentKind | undefined
  missing: boolean
}
type AgentMissingActions = {
  settings: OpenSettings
  install: ToolActs['install']
}
export type ComposerPaneModel = {
  client: WsClient
  overlay: Overlay | null
  phone: boolean
  perm: '' | PermissionMode
  noted: Key | null
  wsRow: WsRow | undefined
  project: Project | undefined
  cur: Row | undefined
  composing: boolean
  text: string
  pending: Ev<'approval_request'> | undefined
  pendingSend?: PendingSend | null
  att: ReturnType<typeof useAttachments>
  bang: boolean
  pickSel: Slot
  optsKey: string
  pickOpts: Record<string, string>
  agent: AgentKind
  defPerm: PermissionMode | null
  reviewer: boolean | null
  newPlan: boolean
  draftFor: string | undefined
  at: { host: HostState; project: Project } | undefined // the new chat's host and project
  handoff: Handoff | undefined // the plan handed off to this new chat
  composer: Pick<
    Parameters<typeof Composer>[0],
    | 'warn'
    | 'slash'
    | 'att'
    | 'quotes'
    | 'input'
    | 'text'
    | 'setText'
    | 'send'
    | 'sendOff'
    | 'sendTip'
    | 'sending'
    | 'sentPulse'
    | 'why'
  >
}
export type ComposerPaneActions = {
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  setPerm: Dispatch<SetStateAction<'' | PermissionMode>>
  setPlan: Dispatch<SetStateAction<PlanPick>>
  setSel: Dispatch<SetStateAction<Slot | null>>
  setNoted: Dispatch<SetStateAction<Key | null>>
  call: WsClient['call']
  setNewOpts: Dispatch<SetStateAction<{ key: string; v: Record<string, string> } | null>>
  chatPlan: (on: boolean) => Promise<unknown> | undefined
  setHandoff: (k: string | undefined, h: null) => void
  chatSel: ChatActs['chatSel']
  switchModel: ChatActs['switchModel']
  busy: ChatActs['busy']
  interrupt: ChatActs['interrupt']
  histKey: ChatActs['histKey']
  queueAct: ChatActs['queueAct']
  settings: OpenSettings
  mcpLogin: ToolActs['mcpLogin']
  children?: ChildActs // the open chat's children chip (a child's composer has none)
}

export const agentMissing = (
  { host, bang, sendAgent, missing }: AgentMissingModel,
  { settings, install }: AgentMissingActions,
) =>
  missing
  && !bang
  && host
  && sendAgent && (
    <div
      className="banner warn agent-missing"
      role="alert"
    >
      <span className="grow">{t('chat.agentMissing', { agent: AGENT_NAME[sendAgent], host: host.name })}</span>
      {installable(sendAgent)
        && (installing(installKey(host.name, sendAgent)) ? (
          <button disabled>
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
          <button onClick={() => install(host.name, sendAgent)}>{t('install.button')}</button>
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
    { pickSel, optsKey, pickOpts, agent, defPerm, reviewer, newPlan, draftFor, handoff, composer, at } = m
  const { setOverlay, setPerm, setPlan, setSel, call, setNewOpts, setHandoff, settings } = a
  const planMode = AGENT_TRAITS[agent].plan && !handoff
  return composing && at ? (
    <Composer
      {...composer}
      rows={phone ? 1 : 4}
      strip={
        handoff && (
          <PlanFrom
            at="p:0"
            title={`«${handoff.title}»`}
            text={handoff.plan}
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
          <div className="small bypass-note">{t('chat.autoNoReviewer')}</div>
        ) : (
          !prefs().bypassNoted
          && (perm || defPerm) === 'bypass' && <div className="small bypass-note">{t('chat.bypassFirst')}</div>
        )
      }
      chips={
        <>
          <PermChip
            value={perm}
            set={setPerm}
            def={defPerm}
            reviewer={reviewer}
            prefix={t('common.permission')}
          />
          <span className="dim small hint trunc">{t(cur ? 'chat.composeHintBack' : 'chat.composeHint')}</span>
        </>
      }
      model={
        <>
          <ModelMenu
            call={call}
            host={at.host.name}
            project={at.project.id}
            value={pickSel}
            set={setSel}
            editLoadout={() => settings('models')}
            options={pickOpts}
            setOption={(id, v) => {
              const { [id]: _, ...rest } = pickOpts
              setNewOpts({ key: optsKey, v: v === null ? rest : { ...rest, [id]: v } })
            }}
            openAgent={(a) => settings('agents', { host: at.host.name, agent: a })}
          />
          <ContextChip
            client={client}
            host={at.host.name}
            agent={pickSel.agent}
            open={overlay?.k === 'usage'}
            setOpen={(o) => setOverlay(o ? { k: 'usage' } : null)}
            keyHint={kbd('u')!}
            details={() => settings('agents', { host: at.host.name, agent: pickSel.agent })}
          />
        </>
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

// The chat's composer: it reads the chat's transcript (held, the cost, a running shell's Stop) and its row (the
// suggestion, the context) itself, so a reply re-renders it, not App.
function ChatComposer({ m, a, row }: { m: ComposerPaneModel; a: ComposerPaneActions; row: Row }) {
  const { client, overlay, phone, noted, project, text, pending, pendingSend, att, bang, composer } = m
  const {
    setOverlay,
    setNoted,
    call,
    chatPlan,
    chatSel,
    switchModel,
    busy,
    interrupt,
    histKey,
    queueAct,
    settings,
    mcpLogin,
  } = a
  const { events, lastHeld, cost, used } = useTranscript(row.key)
  const cur = { ...row, session: useRow(row.key) ?? row.session }
  const held = !pending ? lastHeld : undefined
  const isBusy = midTurn(cur.session.status)
  return (
    <Composer
      {...composer}
      sendTip={composer.sendTip ?? (isBusy ? t('queue.sendTip') : undefined)}
      rows={phone ? 1 : 3}
      placeholder={
        phone
          ? t('chat.placeholderPhone')
          : pending
            ? t('chat.approvalPlaceholder')
            : isBusy
              ? t('queue.placeholder')
              : cur.session.suggestion
                ? t('chat.suggestion', { text: cur.session.suggestion })
                : cur.session.plan
                  ? t('chat.planPlaceholder', { agent: AGENT_NAME[cur.session.agent] })
                  : t('chat.placeholder')
      }
      mode={bang ? 'shell' : cur.session.plan ? 'plan' : undefined}
      plan={AGENT_TRAITS[cur.session.agent].plan ? { on: !!cur.session.plan, set: chatPlan } : undefined}
      strip={
        <>
          {cur.session.newSettings && <div className="strip-note trunc">{t('chat.newSettings')}</div>}
          {!!cur.session.mcp?.length && (
            <div className="strip-note warn trunc">
              {'MCP: '}
              {cur.session.mcp.map((x, i) => (
                <Fragment key={x.name}>
                  {i > 0 && ', '}
                  <button
                    className="link"
                    disabled={!cur.host.connected}
                    title={[
                      t(mcpText(x), { name: x.name }),
                      x.error,
                      t(x.state === 'auth' ? 'mcp.signIn' : 'mcp.restart'),
                    ]
                      .filter(Boolean)
                      .join('\n')}
                    onClick={() =>
                      x.state === 'auth'
                        ? void mcpLogin(cur.host.name, cur.session, x.name)
                        : void call(cur.host.name, 'session.mcpRestart', {
                            session: cur.session.id,
                            server: x.name,
                          }).catch(notifyError)
                    }
                  >
                    {mcpName(x)}
                  </button>
                </Fragment>
              ))}
            </div>
          )}
          <div className="run-row">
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
          <QueueStrip
            items={cur.session.queue ?? []}
            pending={pendingSend?.queued ? pendingSend : null}
            paused={cur.session.queuePaused}
            limited={!!cur.session.limit}
            canSteer={canSteerQueued(cur.session)}
            disabled={!cur.host.connected}
            onAct={queueAct}
          />
        </>
      }
      onKey={(e) => {
        if (e.key === 'Escape' && (pending || held)) return (e.currentTarget.blur(), true) // y / n / a answer from outside the text
        // Tab in an empty composer takes the agent's suggested next message (Session.suggestion), as in Claude Code
        const hint = cur.session.suggestion
        if (e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && hint && !composer.text)
          return (e.preventDefault(), composer.setText(hint), true)
        if (AGENT_TRAITS[cur.session.agent].plan && planKey(e, () => chatPlan(!cur.session.plan))) return true
        histKey(e)
      }}
      chips={<>{bang && <span className="small hint shell-hint trunc">{t('shell.mode')}</span>}</>}
      model={
        <>
          <ModelMenu
            call={call}
            host={cur.host.name}
            project={project?.id}
            fixed={cur.session.agent}
            value={chatSel(cur)}
            set={(m) => switchModel(cur, m)}
            handoff={!cur.session.agentOpen}
            editLoadout={() => settings('models')}
            openAgent={(a) => settings('agents', { host: cur.host.name, agent: a })}
            note={noted === cur.key ? t('models.nextTurn') : undefined}
            options={cur.session.options}
            setOption={(id, v) =>
              run(
                call(cur.host.name, 'session.configure', { session: cur.session.id, options: { [id]: v } }).then(() =>
                  setNoted(cur.key),
                ),
              )
            }
          />
          <ContextChip
            client={client}
            host={cur.host.name}
            agent={cur.session.agent}
            session={cur.session}
            cost={prefs().showCost ? cost : undefined}
            used={used}
            report={() => setOverlay({ k: 'report' })}
            open={overlay?.k === 'usage'}
            setOpen={(o) => setOverlay(o ? { k: 'usage' } : null)}
            keyHint={kbd('u')!}
            compact={
              busy(cur) ? undefined : () => run(call(cur.host.name, 'session.compact', { session: cur.session.id }))
            }
            details={() => settings('agents', { host: cur.host.name, agent: cur.session.agent })}
          />
        </>
      }
      stop={
        canInterrupt(cur.key, cur.session.status)
        && !text.trim()
        && !att.atts.length && (
          <button
            className="primary sm icon-only"
            title={`${t('cmd.interrupt')} (${kbd('.')})`}
            aria-label={t('cmd.interrupt')}
            onClick={() => interrupt()}
          >
            <Icon
              name="stop"
              size={14}
            />
          </button>
        )
      }
    />
  )
}

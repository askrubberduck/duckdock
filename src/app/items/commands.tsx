/** @jsxImportSource react */
// The keymap's commands (Cmd): what each key runs and when it is off; the palette and the Keymap list them too.
import type { Dispatch, SetStateAction } from 'react'

import { traitsOf } from '../../agents.ts'
import { wsFeedOff } from '../../client/board/board.ts'
import { reviewedOf } from '../../client/chat/children.ts'
import { placeOf as forkPlace, type Handoff } from '../../client/chat/handoff.ts'
import type { Ev } from '../../client/chat/transcript.ts'
import { type Feedback, FEEDBACK } from '../../client/feedback.ts'
import { placeOf } from '../../client/sidebar.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { canSubchat, type AgentId, type ScriptState, type Project } from '../../protocol.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { LinkActs } from '../acts/links.ts'
import type { ToolActs } from '../acts/tools.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import type { Row } from '../app-types.ts'
import type { PlanPick } from '../chat/perm-plan.tsx'
import type { Spaces } from '../hooks/use-spaces.ts'
import type { WsRow } from '../hooks/use-workspace.ts'
import { MAC, SHIFT } from '../keys.ts'
import { scriptTitle } from '../layout/dock-tabs.tsx'
import { type useDock } from '../layout/dock.tsx'
import {
  isPage,
  type AddProject,
  type OpenFactory,
  type OpenSettings,
  type LeaveScreen,
  type SetDialog,
  type SetScreen,
  type ShowChanges,
} from '../overlay.ts'
import { prefs, setPrefs, stepZoom } from '../prefs.ts'
import { lab, terminals } from '../shared-prefs.ts'
import { shelf } from '../shared.ts'
import { isRemote, tauri } from '../tauri.ts'
import type { Anchor, MenuItems } from '../ui/menu.tsx'
import { EDITORS } from './files.tsx'
import { canAddWs, type Cmd } from './palette.tsx'
import type { SidebarMenuDeps } from './sidebar.tsx'
type CommandItemsModel = {
  view: string
  remoteBusy: Set<string>
  rightOpen: boolean
  wsKey: string | null
  wsRow: WsRow | undefined
  cur: Row | undefined
  composing: boolean
  lastEnd: Ev<'turn_end'> | undefined
  stoppable: boolean // the open chat's interrupt: a turn, a shell or background work under way (canInterrupt)
  agent: AgentId
  newPlan: boolean
  handoff: Handoff | undefined // the form's plan: its chat starts out of plan mode
  dock: ReturnType<typeof useDock>
  defScript: ScriptState | undefined
  hostTerms: Pick<Spaces, 'host' | 'up' | 'add' | 'quick' | 'acts'>
  here: { h: HostState; p: Project } | undefined
  hereChats: boolean // here is a project of the chats layout: New chat starts there (main.tsx newChat)
  screens: boolean // the workspace's screen: its lab is on, and this is no paired device
  foreman: boolean // there is one to talk to
  botHosts: string[] // where a bot can be made, the current host first; none on a paired device
  canAway: boolean // the open chat can be put away (protocol/away.ts canPutAway)
  canSplit: boolean // the focused group has another tab to keep (client/layout.ts split); never on a phone
}
type CommandItemsActions = {
  snooze: () => void
  markDone: () => void // done, or back when it is done already
  newBot: (host: string) => void
  openForeman: () => void
  setScreen: SetScreen
  leaveScreen: LeaveScreen
  setDialog: SetDialog
  setRenaming: Dispatch<SetStateAction<string | null>>
  setCtx: Dispatch<SetStateAction<{ at: Anchor; items: MenuItems } | null>>
  unfoldSide: () => void
  toggleSide: () => void
  foldDock: (on?: boolean) => void // the dock group folded or opened (use-panes.ts)
  toggleLeft: () => void
  setPlan: Dispatch<SetStateAction<PlanPick>>
  chatPlan: (on: boolean) => Promise<unknown> | undefined
  archiveWs: WorkspaceActs['archiveWs']
  showChanges: ShowChanges
  openScreen: () => void
  busy: ChatActs['busy']
  continueWith: ChatActs['continueWith']
  cycleEffort: ChatActs['cycleEffort']
  native: ChatActs['native']
  remove: ChatActs['remove']
  interrupt: ChatActs['interrupt']
  remote: ChatActs['remote']
  review: ChatActs['review']
  exportMd: ChatActs['exportMd']
  forkAt: ChatActs['forkAt']
  subAt: ChatActs['subAt']
  btwDraft: () => void // "/btw " in the open chat's composer, focused
  openEditor: LinkActs['openEditor']
  settings: OpenSettings
  openFactory: OpenFactory
  addProject: AddProject
  newWsIn: WorkspaceActs['newWsIn']
  newChat: () => void
  addHost: () => void
  hostItems: () => MenuItems
  checkUpdate: ToolActs['checkUpdate']
  feedback: (kind: Feedback) => void
  hostCard: () => void
  putWs: WorkspaceActs['putWs']
  setFeed: SidebarMenuDeps['setFeed']
  split: (dir: 'row' | 'col') => void // the focused tab into a new group beside its own
}

export const commandItems = (
  {
    view,
    remoteBusy,
    rightOpen,
    wsKey,
    wsRow,
    cur,
    composing,
    lastEnd,
    stoppable,
    agent,
    newPlan,
    handoff,
    dock,
    defScript,
    hostTerms,
    here,
    hereChats,
    screens,
    canAway,
    canSplit,
    foreman,
    botHosts,
  }: CommandItemsModel,
  {
    snooze,
    markDone,
    newBot,
    openForeman,
    setScreen,
    leaveScreen,
    setDialog,
    setRenaming,
    setCtx,
    unfoldSide,
    toggleSide,
    foldDock,
    toggleLeft,
    setPlan,
    chatPlan,
    archiveWs,
    showChanges,
    openScreen,
    busy,
    continueWith,
    cycleEffort,
    native,
    remove,
    interrupt,
    remote,
    review,
    exportMd,
    forkAt,
    subAt,
    btwDraft,
    openEditor,
    settings,
    openFactory,
    addProject,
    newWsIn,
    newChat,
    addHost,
    hostItems,
    checkUpdate,
    feedback,
    hostCard,
    putWs,
    setFeed,
    split,
  }: CommandItemsActions,
): Cmd[] =>
  remoteCut([
    { id: 'palette', key: 'k', label: t('cmd.palette'), run: () => setDialog({ k: 'palette', q: '' }) },
    { id: 'searchMessages', key: 'F', label: t('cmd.searchMessages'), run: () => setDialog({ k: 'search', q: '' }) },
    { id: 'newChat', key: 'n', label: t('cmd.newChat'), run: newChat, off: !wsRow && !(here && hereChats) },
    {
      id: 'newWs',
      key: 'N',
      label: t('cmd.newWs'),
      run: () => here && newWsIn(here.h.name, here.p),
      off: !here || !canAddWs(here.h, here.p),
      keywords: 'branch pull request pr',
    },
    {
      id: 'archive',
      key: 'A',
      label: t('cmd.archive'),
      run: () => wsRow && archiveWs(wsRow.host, wsRow.ws),
      off: !wsRow || wsRow.ws.mode === 'folder' || !!wsRow.ws.archivedAt,
    },
    { id: 'snooze', key: 'L', label: t('away.snoozeCmd'), run: snooze, off: !canAway, keywords: 'later remind позже' },
    {
      id: 'done',
      key: 'D',
      label: t(cur?.session.away && cur.session.away.until === undefined ? 'away.backCmd' : 'away.doneCmd'),
      run: markDone,
      off: !canAway,
      keywords: 'inbox put away разобрать',
    },
    {
      id: 'pin',
      key: 'P',
      label: t(wsKey && placeOf(shelf(), wsKey) === 'pin' ? 'cmd.unpin' : 'cmd.pin'),
      run: () => wsKey && putWs(wsKey, placeOf(shelf(), wsKey) === 'pin' ? null : 'pin'),
      off: !wsRow || !!wsRow.ws.archivedAt,
    },
    {
      id: 'rename',
      bare: 'F2',
      label: t('cmd.renameWs'),
      run: () => wsKey && setRenaming(`w${wsKey}`),
      off: !wsRow?.host.connected || !!wsRow.ws.archivedAt,
    },
    // the open workspace's chats out of the feed or back; off by its project, it waits for that
    ((off) => ({
      id: 'feed',
      label: t(off ? 'menu.feedOn.workspace' : 'menu.feedOff.workspace'),
      run: () => wsRow && void setFeed(wsRow.host.name, { id: wsRow.ws.id }, !off),
      off: !wsRow?.host.connected || !!wsRow.ws.archivedAt || (!!off && off !== 'workspace'),
      keywords: 'feed board mute',
    }))(wsRow && wsFeedOff(wsRow.host, wsRow.ws)),
    { id: 'exportMd', label: t('export.cmd'), run: () => cur && exportMd(cur), off: !cur?.host.connected },
    {
      id: 'hosts',
      key: 'H',
      label: t('cmd.hosts'),
      run: () => {
        const b = document.querySelector('.host-sw')
        if (b) setCtx({ at: b.getBoundingClientRect(), items: hostItems() })
      },
    },
    { id: 'addProject', key: 'O', label: t('cmd.addProject'), run: () => addProject(), keywords: 'repo folder open' },
    {
      id: 'editor',
      key: 'e',
      label: t('cmd.editor', { editor: EDITORS[prefs().editor]() }),
      run: () => wsRow && openEditor(wsRow.host.name, wsRow.ws.dir),
      off: !wsRow,
    },
    {
      id: 'native',
      key: 'o',
      label: t(cur?.session.status === 'released' ? 'cmd.backToChat' : 'cmd.native'),
      run: () => native(),
      off: !cur,
    },
    {
      id: 'shell',
      key: 't',
      label: t('cmd.shell'),
      run: () => (unfoldSide(), dock.add()),
      off: !wsRow || !terminals(),
    },
    {
      id: 'hostShell',
      label: t('cmd.hostShell', { host: hostTerms.host }),
      run: () => void hostTerms.add(),
      off: !hostTerms.up || !terminals(),
      keywords: 'shell ssh',
    },
    {
      id: 'quickTerm',
      bare: `${MAC ? '⌃' : 'Ctrl+'}\``,
      label: t('cmd.quickTerm'),
      run: () => hostTerms.acts.quick(),
      off: !terminals() || (!hostTerms.up && !hostTerms.quick),
      keywords: 'shell console',
    },
    {
      id: 'run',
      key: 'r',
      label: t('cmd.run', { name: defScript ? scriptTitle(defScript) : '' }),
      off: !defScript,
      run: () => defScript && (defScript.running ? dock.stop([defScript.name]) : dock.run(defScript.name)),
    },
    {
      id: 'review',
      label: t('review.action'),
      run: () => cur && review(cur.host.name, cur.session.workspace.id, reviewedOf(cur.session)),
      off: !cur,
      keywords: 'review verdict approve reject codex claude',
    },
    {
      id: 'changes',
      label: t('menu.showChanges'),
      run: () => showChanges(),
      off: !wsRow,
      keywords: 'diff review all changes',
    },
    ...(screens
      ? [
          {
            id: 'screen',
            label: t('cmd.screen'),
            run: openScreen,
            off: !wsRow,
            keywords: 'browser chrome page preview',
          },
        ]
      : []),
    { id: 'sidebar', key: 'b', label: t('bar.left'), run: toggleLeft },
    ...(tauri
      ? [
          {
            id: 'zoomIn',
            key: '=',
            label: t('cmd.zoomIn'),
            run: () => setPrefs({ zoom: stepZoom(prefs().zoom, 1) }),
            over: true,
          },
          {
            id: 'zoomOut',
            key: '-',
            label: t('cmd.zoomOut'),
            run: () => setPrefs({ zoom: stepZoom(prefs().zoom, -1) }),
            over: true,
          },
          { id: 'zoomReset', key: '0', label: t('cmd.zoomReset'), run: () => setPrefs({ zoom: 100 }), over: true },
        ]
      : []),
    { id: 'panel', key: 'd', label: t('bar.side'), run: toggleSide, off: !wsRow },
    { id: 'splitRight', label: t('pane.splitRight'), run: () => split('row'), off: !canSplit },
    { id: 'splitDown', label: t('pane.splitDown'), run: () => split('col'), off: !canSplit },
    {
      id: 'dock',
      key: 'j',
      label: t('cmd.dock'),
      run: () => (rightOpen ? foldDock() : (unfoldSide(), foldDock(false))),
      off: !wsRow,
      keywords: 'terminal setup run scripts fold',
    },
    {
      id: 'interrupt',
      key: '.',
      label: t('cmd.interrupt'),
      run: () => interrupt(),
      off: !stoppable,
    },
    { id: 'remove', key: 'Backspace', label: t('cmd.removeChat'), run: () => remove(), off: !cur || composing }, // the composer hides the chat
    {
      id: 'remote',
      label: t('cmd.remote'),
      run: () => cur && remote(cur),
      off: !cur || composing || remoteBusy.has(cur.key) || !traitsOf(cur.session.agent).remote,
      keywords: 'claude.ai mirror',
    },
    { id: 'import', key: 'i', label: t('cmd.import'), run: () => setDialog({ k: 'import' }) },
    { id: 'addHost', label: t('cmd.addHost'), run: addHost, keywords: 'ssh' },
    { id: 'settings', key: ',', label: t('cmd.settings'), run: () => settings() },
    { id: 'checkUpdate', label: t('cmd.checkUpdate'), run: checkUpdate, keywords: 'update upgrade version brew' },
    ...FEEDBACK.map((kind) => ({
      id: `feedback.${kind}`,
      label: t(`feedback.${kind}`),
      run: () => feedback(kind),
      keywords: 'feedback issue github help',
    })),
    {
      id: 'notices',
      label: t('cmd.notices'),
      run: () => setDialog({ k: 'notices' }),
      keywords: 'toasts errors log history',
    },
    {
      id: 'status',
      key: 'S',
      label: t('cmd.status'),
      run: hostCard,
      keywords: 'host load ports reconnect restart summary',
    },
    { id: 'keys', key: '/', label: t('cmd.keys'), run: () => setDialog({ k: 'keys' }), keywords: 'shortcuts hotkeys' },
    {
      id: 'usage',
      key: 'u',
      label: t('cmd.usage'),
      run: () => setDialog({ k: 'usage' }),
      off: !wsRow || view !== 'chat' || (!cur && !composing),
      keywords: 'limits plan quota credits context compact',
    },
    {
      id: 'work',
      label: t('work.cmd'),
      run: () => setScreen({ k: 'work' }),
      keywords: 'board tickets issues kanban factory',
    },
    {
      id: 'board',
      label: t('board.cmd'),
      run: () => here && setScreen({ k: 'board', host: here.h.name, project: here.p.id }),
      off: !here || !lab('board'),
      keywords: 'board posts feed agents tags',
    },
    {
      id: 'factory',
      label: t('factory.cmd'),
      run: () => openFactory(),
      keywords: 'line queue andon agents',
      off: !lab('factory'),
    },
    {
      id: 'labs',
      label: t('labs.title'),
      run: () => setDialog({ k: 'labs' }),
      keywords: 'labs experiments эксперименты',
    }, // the palette lists it only once "labs" is typed whole
    {
      id: 'report',
      label: t('cmd.report'),
      run: () => setScreen({ k: 'report' }),
      keywords: 'usage cost tokens spend',
    },
    {
      id: 'automations',
      label: t('auto.title'),
      run: () => setScreen({ k: 'automations' }),
      keywords: 'routines automations schedule cron сценарии автоматизации расписание',
    },
    {
      id: 'foreman',
      label: t('foreman.name'),
      off: !foreman,
      run: () => openForeman(),
      keywords: 'foreman factory questions мастер фабрика вопросы',
    },
    {
      id: 'newBot',
      label: t('helper.new'),
      off: !botHosts.length,
      run: () => newBot(botHosts[0]!),
      keywords: 'bots helpers roles memory боты помощники роли память',
    },
    {
      id: 'accounts',
      label: t('cmd.accounts'),
      run: () => setScreen({ k: 'accounts' }),
      keywords: 'accounts plans limits billing subscription аккаунты планы лимиты оплата',
    },
    {
      id: 'decisions',
      label: t('cmd.decisions'),
      off: !lab('factory'),
      run: () => setDialog({ k: 'decisions', q: '' }),
      keywords: 'factory decisions journal фабрика решения журнал',
    },
    {
      id: 'handoff',
      label: t('cmd.handoff'),
      run: () => cur && continueWith(cur),
      off: !cur || composing || busy(cur),
      keywords: 'handoff agent claude codex opencode',
    },
    {
      id: 'sub',
      key: 'K',
      label: t('cmd.sub'),
      run: () => cur && subAt(cur),
      off: !cur || composing || !canSubchat(cur.session),
      keywords: 'subchat side question fork подчат',
    },
    {
      id: 'btw',
      label: t('cmd.btw'),
      run: btwDraft,
      off: !cur || composing || !canSubchat(cur.session),
      keywords: 'btw side question aside побочный вопрос',
    },
    {
      id: 'fork',
      label: t(forkPlace('chat').cmd),
      run: () => cur && lastEnd && forkAt(cur).to('chat', lastEnd.seq),
      off: !cur || composing || busy(cur) || !lastEnd,
      keywords: 'fork branch copy',
    },
    // ⇧Tab: the composer's key
    {
      id: 'plan',
      bare: `${SHIFT}Tab`,
      label: t('cmd.plan'),
      run: () => (composing ? setPlan(newPlan ? 'off' : 'on') : chatPlan(!cur?.session.plan)),
      off: !(composing ? traitsOf(agent).plan && !handoff : cur && traitsOf(cur.session.agent).plan),
      keywords: 'plan mode',
    },
    {
      id: 'effort',
      key: '?',
      label: t('cmd.cycleEffort'),
      run: cycleEffort,
      off: !wsRow || (!composing && !cur),
    },
  ]).map((c) => (IN_CHAT.has(c.id) ? { ...c, run: () => (leaveScreen(isPage), c.run()) } : c))

// These show in the chat or its columns: a page in place of them closes first.
const IN_CHAT = new Set([
  'newChat',
  'snooze',
  'done',
  'native',
  'shell',
  'run',
  'review',
  'changes',
  'panel',
  'splitRight',
  'splitDown',
  'dock',
  'usage',
  'handoff',
  'sub',
  'btw',
  'fork',
  'plan',
  'effort',
])
// On a paired device (serve --remote, REMOTE_DENIED) what it may not do is never offered: the agent's own
// CLI in one, the Mac's editor, hosts, Labs and its own update.
const REMOTE_OFF = new Set(['editor', 'native', 'addHost', 'labs', 'checkUpdate'])

const remoteCut = (cs: Cmd[]) => (isRemote ? cs.map((c) => (REMOTE_OFF.has(c.id) ? { ...c, off: true } : c)) : cs)

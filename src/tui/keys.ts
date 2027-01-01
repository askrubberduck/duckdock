// Keymap and layout rules for the TUI shell. One table drives key dispatch, the footer and the ? menu.
import { limitLevel, primaryWindows, windowLabel } from '../client/agents/models.ts'
import { placeOf } from '../client/chat/handoff.ts'
import { TODO_GLYPH, todoCount } from '../client/chat/steps.ts'
import { changeOf, toolLabel, type Answer } from '../client/chat/tools.ts'
import { SPIN } from '../client/clock.ts'
import { summary, tokens } from '../client/format.ts'
import { MARK_LOOK, usd, agentName } from '../client/look.ts'
import { type StatusField } from '../client/prefs.ts'
import { ctxLevel, ctxPct, ESC_AGAIN, MARKS, type Mark } from '../client/store.ts'
import { span } from '../client/time.ts'
import { t, tn, type MsgKey } from '../i18n/index.ts'
import {
  VERSION,
  type AgentId,
  type ContextUsage,
  type PermissionMode,
  type TodoItem,
  type UsageWindow,
} from '../protocol.ts'

// Two zones: the workspaces list on the left; the main view's tabs for the selected workspace on the right: its chats
// (the composer), changes (file list and diff) and scripts (list and log). ws: also the main view on a workspaces
// row (its info, a project's trust).
export type View = 'ws' | 'changes' | 'scripts' | 'chats'
export type Ctx = View | 'main' | 'global'
export const LISTS: Ctx[] = ['ws', 'changes', 'scripts']

// keys[0] is the one shown (show: instead). A list's printable keys are verbs while it has focus; the composer's
// ("chats") are the router's and the textarea's (see route), listed here for the hint and ?. A meta (alt) key works
// from anywhere, the composer too, for the terminals that send one. No keys: a / command and palette row. desc: what
// the / list, the palette and ? say, where the footer's short label would only repeat the name.
export interface Binding {
  id: string
  ctx: Ctx[]
  keys: string[]
  label: MsgKey
  footer?: boolean
  show?: string
  desc?: MsgKey
}
const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9']

const G: Ctx[] = ['global']
export const KEYS: Binding[] = [
  // While a turn runs, from anywhere (route): first in every hint then.
  { id: 'interrupt', ctx: ['chats', ...LISTS, 'main'], keys: ['escape'], label: 'tui.k.interrupt', footer: true },
  // The next chat waiting for the human: an approval answered on the notice line, else its chat opened (live only while
  // one waits). The composer's ! is shell mode, in every view: M-! is this one's key.
  {
    id: 'approvals',
    ctx: [...LISTS, 'main', 'chats'],
    keys: ['meta+!'],
    label: 'tui.k.approvals',
    footer: true,
    desc: 'tui.d.approvals',
  },
  // First in its group: on an archived row it is the one footer key that matters.
  { id: 'restoreWs', ctx: ['ws'], keys: ['r'], label: 'tui.k.restoreWs', footer: true },
  { id: 'restartHostd', ctx: ['ws'], keys: ['R'], label: 'tui.k.restartHostd', footer: true },
  // The footer's order, most used first: a narrow one drops from the end.
  { id: 'open', ctx: ['ws'], keys: ['return'], label: 'tui.k.open', footer: true },
  { id: 'newWs', ctx: ['ws'], keys: ['n'], label: 'tui.k.newWs', footer: true },
  // The chats layout's n, as the footer and ? say it: n itself is newWs's key (acts/acts.ts live: one of the two, by the
  // row's project).
  { id: 'newWs', ctx: ['ws'], keys: [], label: 'tui.k.newChat', footer: true, show: 'n', desc: 'tui.d.newChatIn' },
  { id: 'removeWs', ctx: ['ws'], keys: ['d'], label: 'tui.k.removeWs', footer: true },
  // A live chat's row's d, as the footer and ? say it: it archives (acts/acts.ts live: one of the two, by the row).
  { id: 'removeWs', ctx: ['ws'], keys: [], label: 'tui.k.archiveChat', footer: true, show: 'd' },
  { id: 'snooze', ctx: ['ws'], keys: ['z'], label: 'tui.k.snooze', footer: true, desc: 'away.snoozeCmd' },
  { id: 'markDone', ctx: ['ws'], keys: ['x'], label: 'tui.k.markDone', footer: true, desc: 'away.doneCmd' },
  // On a chat put away z and x bring it back (acts/ws.ts), as the footer and ? say it.
  { id: 'bringBack', ctx: ['ws'], keys: [], label: 'tui.k.bringBack', footer: true, show: 'z x', desc: 'away.backCmd' },
  { id: 'rename', ctx: ['ws'], keys: ['l'], label: 'tui.k.rename', footer: true, desc: 'tui.d.rename' },
  { id: 'info', ctx: ['ws'], keys: ['w'], label: 'tui.k.wsInfo', footer: true },
  { id: 'addProject', ctx: ['ws'], keys: ['a'], label: 'tui.k.addProject', footer: true },
  // An imported chat lands in a folder workspace of its own dir.
  { id: 'import', ctx: ['ws'], keys: ['I'], label: 'tui.k.import', footer: true, desc: 'tui.d.import' },
  { id: 'editor', ctx: ['ws'], keys: ['e'], label: 'tui.k.editor', footer: true, desc: 'tui.d.editor' },
  // q on an open artifact (use-art-view.ts): a comment, its path quoted
  { id: 'artComment', ctx: ['ws'], keys: ['q'], label: 'tui.k.artComment', desc: 'tui.d.artComment' },
  { id: 'checks', ctx: ['ws'], keys: ['c'], label: 'tui.k.checks', footer: true, desc: 'tui.d.checks' },
  { id: 'stackDown', ctx: ['ws'], keys: ['['], label: 'tui.k.stackDown', footer: true, desc: 'tui.d.stackDown' },
  { id: 'stackUp', ctx: ['ws'], keys: [']'], label: 'tui.k.stackUp', footer: true, desc: 'tui.d.stackUp' },
  { id: 'stackRebase', ctx: ['ws'], keys: ['S'], label: 'tui.k.stackRebase', desc: 'tui.d.stackRebase' },
  { id: 'stackSync', ctx: ['ws'], keys: [], label: 'tui.k.stackSync', desc: 'tui.d.stackSync' },
  { id: 'trust', ctx: ['ws'], keys: ['p'], label: 'tui.k.trust', footer: true, desc: 'tui.d.trust' },
  { id: 'hostInfo', ctx: ['ws'], keys: ['H'], label: 'tui.k.hostInfo', footer: true, desc: 'tui.d.hostInfo' },
  { id: 'moveWs', ctx: ['ws'], keys: ['m'], label: 'tui.k.moveWs', desc: 'tui.d.moveWs' },
  { id: 'feed', ctx: ['ws'], keys: ['F'], label: 'tui.k.feed', desc: 'tui.d.feed' },
  { id: 'arts', ctx: ['ws'], keys: ['o'], label: 'tui.k.arts', desc: 'tui.d.arts' },
  // workspace.git on the branch's upstream (live with a branch and an origin).
  { id: 'gitFetch', ctx: ['ws'], keys: ['f'], label: 'git.fetch', desc: 'tui.d.gitFetch' },
  { id: 'gitPull', ctx: ['ws'], keys: ['P'], label: 'git.pull', desc: 'tui.d.gitPull' },
  { id: 'gitPush', ctx: ['ws'], keys: ['U'], label: 'git.push', desc: 'tui.d.gitPush' },
  { id: 'ticketWs', ctx: ['ws'], keys: ['T'], label: 'tui.k.ticket', desc: 'tui.d.ticket' },
  { id: 'ticketAttach', ctx: ['ws'], keys: ['L'], label: 'ticket.attach', desc: 'ticket.manage' },
  { id: 'ticketDetach', ctx: ['ws'], keys: ['Y'], label: 'ticket.detach', desc: 'ticket.detach' },
  { id: 'ticketView', ctx: ['ws'], keys: ['t'], label: 'tui.k.ticketView', desc: 'tui.d.ticketView' },
  { id: 'board', ctx: ['ws'], keys: ['B'], label: 'tui.k.board', desc: 'tui.d.board' }, // the project's board
  { id: 'layout', ctx: ['ws'], keys: ['v'], label: 'tui.k.layout', desc: 'tui.d.layout' }, // chats or workspaces
  // The selected workspace's chats, shown in the main view while the panel has focus.
  // From the changes and scripts tabs: back to the chats' (← the last, → the first).
  { id: 'tabPrev', ctx: LISTS, keys: ['left'], label: 'tui.k.tabPrev' },
  { id: 'tabNext', ctx: LISTS, keys: ['right'], label: 'tui.k.tabNext' },
  // The composer: it always types; these keys are its own (the textarea's, or route's), in its hint.
  { id: 'send', ctx: ['chats'], keys: ['return'], label: 'tui.k.send', footer: true },
  { id: 'newline', ctx: ['chats'], keys: ['ctrl+j'], show: 'S-enter ^j', label: 'tui.k.newline' },
  { id: 'paste', ctx: ['chats'], keys: ['ctrl+v'], label: 'tui.k.paste' },
  { id: 'planMode', ctx: ['chats'], keys: ['shift+tab'], label: 'tui.k.planMode' },
  { id: 'editDraft', ctx: ['chats'], keys: ['ctrl+g'], label: 'tui.k.editDraft' }, // $VISUAL on this machine // in ? only: the 80-column footer keeps ^k and tab mid-turn
  { id: 'commands', ctx: ['chats'], keys: ['/'], label: 'tui.k.commands', footer: true },
  { id: 'shellMode', ctx: ['chats'], keys: ['!'], label: 'tui.k.shellMode' },
  { id: 'clearDraft', ctx: ['chats'], keys: [], label: 'tui.k.clearDraft', show: 'esc esc' },
  // The chat's draft text replaced elsewhere (its line over the composer; live while there is one).
  { id: 'lostCopy', ctx: ['chats'], keys: ['meta+c'], label: 'tui.k.lostCopy' },
  { id: 'usageLimit', ctx: ['chats'], keys: [], label: 'usageLimit.title' },
  { id: 'lostDismiss', ctx: ['chats'], keys: ['meta+x'], label: 'tui.k.lostDismiss' },
  // The running turn's diff, from its working line's files (live while it has some). M-d is the composer's.
  { id: 'turnDiff', ctx: ['chats'], keys: ['meta+t'], label: 'tui.k.turnDiff' },
  // ← → with nothing typed (else they move the cursor).
  { id: 'tabPrev', ctx: ['chats'], keys: ['left', 'meta+['], label: 'tui.k.tabPrev' },
  { id: 'tabNext', ctx: ['chats'], keys: ['right', 'meta+]'], label: 'tui.k.tabNext' },
  { id: 'tab', ctx: ['chats'], keys: DIGITS.map((d) => `meta+${d}`), label: 'tui.k.tab', show: 'M-1-9' },
  // The chat's commands: / and the palette.
  { id: 'model', ctx: ['chats'], keys: ['meta+m'], show: 'M-m', label: 'tui.k.model', desc: 'tui.d.model' },
  { id: 'retry', ctx: ['chats'], keys: ['meta+r'], show: 'M-r', label: 'chat.retry', desc: 'tui.d.retry' },
  { id: 'copyLast', ctx: ['chats'], keys: ['meta+y'], show: 'M-y', label: 'tui.k.copyLast', desc: 'tui.d.copyLast' },
  { id: 'run', ctx: ['chats'], keys: [], label: 'box.chip' },
  { id: 'usage', ctx: ['chats'], keys: [], label: 'tui.k.usage', desc: 'tui.d.usage' },
  { id: 'todos', ctx: ['chats'], keys: [], label: 'tui.k.todos', desc: 'tui.d.todos' },
  { id: 'tasks', ctx: ['chats'], keys: [], label: 'tui.k.tasks', show: '↓', desc: 'tui.d.tasks' }, // ↓ in an empty composer, while the running strip shows
  { id: 'expand', ctx: ['chats'], keys: [], label: 'tui.k.expand', desc: 'tui.d.expand' },
  { id: 'exportMd', ctx: ['chats'], keys: [], label: 'tui.k.export', desc: 'export.cmd' },
  { id: 'newChat', ctx: ['chats'], keys: [], label: 'tui.k.newChat', desc: 'tui.d.newChat' },
  { id: 'removeChat', ctx: ['chats'], keys: [], label: 'tui.k.removeChat', desc: 'tui.d.removeChat' },
  { id: 'native', ctx: ['chats'], keys: [], label: 'tui.k.native', desc: 'tui.d.native' },
  { id: 'shell', ctx: ['chats'], keys: [], label: 'tui.k.shell', desc: 'tui.d.shell' },
  { id: 'shellNext', ctx: ['chats', 'global'], keys: ['ctrl+]'], label: 'tui.k.shellNext', desc: 'tui.d.shellNext' },
  { id: 'shellNew', ctx: ['chats'], keys: [], label: 'tui.k.shellNew', desc: 'tui.d.shellNew' },
  { id: 'remote', ctx: ['chats'], keys: [], label: 'tui.k.remote', desc: 'tui.d.remote' },
  { id: 'keepWarm', ctx: ['chats'], keys: [], label: 'agents.keepWarm', desc: 'chat.keepWarmTip' }, // AGENT_TRAITS keepWarm only
  // A picker of the chat's finished turns, then session.fork / session.rewind at the one picked.
  { id: 'forkTab', ctx: ['chats'], keys: [], label: placeOf('chat').cmd, desc: 'tui.d.forkTab' },
  { id: 'forkWs', ctx: ['chats'], keys: [], label: placeOf('workspace').cmd, desc: 'tui.d.forkWs' },
  { id: 'forkHost', ctx: ['chats'], keys: [], label: placeOf('host').cmd, desc: 'tui.d.forkHost' },
  { id: 'rewind', ctx: ['chats'], keys: [], label: 'fork.resetBtn', desc: 'tui.d.rewind' },
  { id: 'handoffPlan', ctx: ['chats'], keys: [], label: 'ap.handoffPlan', desc: 'tui.d.handoffPlan' },
  // Subchats: one from a turn (the picker), the chat's list, and in a subchat its answer back, writes, its parent.
  { id: 'sub', ctx: ['chats'], keys: [], label: 'sub.here', desc: 'tui.d.sub' },
  { id: 'subs', ctx: ['chats'], keys: [], label: 'sub.list', desc: 'tui.d.subs' },
  { id: 'subReturn', ctx: ['chats'], keys: [], label: 'tui.k.subReturn', desc: 'tui.d.subReturn' },
  { id: 'subWrite', ctx: ['chats'], keys: [], label: 'sub.writeTip', desc: 'tui.d.subWrite' },
  { id: 'subRead', ctx: ['chats'], keys: [], label: 'sub.readTip', desc: 'tui.d.subRead' },
  { id: 'subParent', ctx: ['chats'], keys: [], label: 'tui.k.subParent', desc: 'tui.d.subParent' },
  { id: 'btw', ctx: ['chats'], keys: [], label: 'tui.k.btw', desc: 'tui.d.btw' },
  { id: 'review', ctx: ['chats'], keys: [], label: 'review.action', desc: 'review.tip' },
  { id: 'reviewTurn', ctx: ['chats'], keys: [], label: 'review.turn', desc: 'review.tip' },
  { id: 'findings', ctx: ['chats'], keys: [], label: 'review.findingsTitle', desc: 'tui.d.findings' },
  // session.deliver on the open chat's oldest message still waiting for its user.
  { id: 'deliver', ctx: ['chats'], keys: [], label: 'msg.deliver', desc: 'tui.d.deliver' },
  { id: 'discard', ctx: ['chats'], keys: [], label: 'msg.discard', desc: 'tui.d.discard' },
  { id: 'queue', ctx: ['chats'], keys: ['meta+q'], show: 'M-q', label: 'queue.title', desc: 'queue.cmd' },
  { id: 'factory', ctx: G, keys: [], label: 'factory.title', desc: 'factory.cmd' },
  { id: 'automations', ctx: G, keys: [], label: 'auto.title', desc: 'tui.d.auto' },
  { id: 'aboutBot', ctx: ['chats'], keys: ['ctrl+o'], label: 'helper.about', footer: true }, // in a bot's conversation
  { id: 'helpers', ctx: G, keys: [], label: 'helper.flock', desc: 'tui.d.helpers' },
  { id: 'labs', ctx: G, keys: [], label: 'labs.title', desc: 'labs.cmd' },
  { id: 'accounts', ctx: G, keys: [], label: 'tui.k.accounts', desc: 'tui.d.accounts' },
  { id: 'devices', ctx: G, keys: [], label: 'settings.page.remote', desc: 'devices.cmd' }, // serve --remote's paired devices
  { id: 'groups', ctx: G, keys: [], label: 'settings.page.groups', desc: 'tui.d.groups' }, // the host groups
  { id: 'kits', ctx: G, keys: [], label: 'settings.page.kits', desc: 'tui.d.kits' }, // the kit library and the hosts' kits
  { id: 'env', ctx: G, keys: [], label: 'settings.page.env', desc: 'tui.d.env' }, // the hosts' variables and the vault
  { id: 'permissions', ctx: G, keys: [], label: 'settings.page.permissions', desc: 'tui.d.permissions' }, // the hosts' rules
  { id: 'subchats', ctx: G, keys: [], label: 'settings.page.subchats', desc: 'tui.d.subchats' }, // the bounds of the hosts' subchats
  { id: 'prefs', ctx: G, keys: [], label: 'settings.title', desc: 'prefs.cmd' }, // prefs.json: Settings › General's
  { id: 'statusline', ctx: G, keys: [], label: 'statusline.title', desc: 'statusline.cmd' }, // the chat's status line fields
  { id: 'terminals', ctx: G, keys: [], label: 'dock.terms', desc: 'tui.d.terminals' }, // the hosts' own, in their spaces
  { id: 'archive', ctx: G, keys: [], label: 'settings.page.archive', desc: 'tui.d.archive' }, // the hosts' archive on this machine
  { id: 'fold', ctx: ['changes'], keys: ['return', 'space'], label: 'tui.k.fold', footer: true },
  { id: 'tree', ctx: ['changes'], keys: ['t'], label: 'tui.k.tree', footer: true },
  { id: 'turnPrev', ctx: ['changes'], keys: ['['], label: 'tui.k.turnPrev', footer: true },
  { id: 'turnNext', ctx: ['changes'], keys: [']'], label: 'tui.k.turnNext', footer: true },
  { id: 'base', ctx: ['changes'], keys: ['b'], label: 'tui.k.base', footer: true },
  { id: 'editor', ctx: ['changes'], keys: ['e'], label: 'tui.k.editor', footer: true, desc: 'tui.d.editor' },
  { id: 'toggle', ctx: ['scripts'], keys: ['space'], label: 'tui.k.toggle', footer: true },
  { id: 'restart', ctx: ['scripts'], keys: ['r'], label: 'tui.k.restart', footer: true },
  { id: 'showMain', ctx: ['scripts'], keys: ['return'], label: 'tui.k.showLog', footer: true },
  { id: 'filter', ctx: ['ws'], keys: ['/'], label: 'tui.k.filter' },
  // One palette: chats, workspaces and actions; ? and the activity log are views of it.
  { id: 'palette', ctx: ['chats', 'global'], keys: ['ctrl+k'], label: 'tui.k.palette', footer: true },
  // Every chat's messages (the palette's message group, in full).
  { id: 'search', ctx: ['chats', 'global'], keys: ['ctrl+f'], label: 'tui.k.search', desc: 'tui.d.search' },
  // tab: between the workspaces list and the main view (the composer, or the changes' or scripts' list).
  { id: 'next', ctx: ['chats', 'global'], keys: ['tab'], label: 'tui.k.next', footer: true },
  // Straight to a tab (^d in the composer only with nothing typed: else it deletes).
  { id: 'changesTab', ctx: G, keys: ['ctrl+d'], label: 'tui.p.changes', desc: 'tui.d.changesTab' },
  { id: 'scriptsTab', ctx: G, keys: ['ctrl+s'], label: 'tui.p.scripts', desc: 'tui.d.scriptsTab' },
  { id: 'down', ctx: [...LISTS, 'main'], keys: ['down', 'j'], label: 'tui.k.down' },
  { id: 'up', ctx: [...LISTS, 'main'], keys: ['up', 'k'], label: 'tui.k.up' },
  { id: 'scrollDown', ctx: ['main', 'global'], keys: ['J', 'pagedown'], label: 'tui.k.scrollDown', footer: true },
  { id: 'scrollUp', ctx: ['main', 'global'], keys: ['K', 'pageup'], label: 'tui.k.scrollUp', footer: true },
  // As in less: g the oldest loaded (the top loads the page before), G the newest and following again.
  { id: 'top', ctx: ['main'], keys: ['g', 'home'], label: 'tui.k.top', desc: 'tui.d.top' },
  { id: 'top', ctx: ['chats'], keys: ['meta+g'], label: 'tui.k.top', desc: 'tui.d.top' },
  { id: 'bottom', ctx: ['main'], keys: ['G', 'end'], label: 'tui.k.bottom', desc: 'tui.d.bottom' },
  { id: 'bottom', ctx: ['chats'], keys: ['meta+G'], label: 'tui.k.bottom', desc: 'tui.d.bottom' },
  { id: 'viewMain', ctx: ['chats', 'changes', 'scripts'], keys: ['meta+v'], label: 'tui.k.viewMain' },
  { id: 'nextUnread', ctx: ['chats', 'global'], keys: ['meta+u'], label: 'tui.k.nextUnread', desc: 'tui.d.nextUnread' },
  { id: 'nextUnread', ctx: ['ws'], keys: ['u'], label: 'tui.k.nextUnread', desc: 'tui.d.nextUnread' },
  // From a list: back to the composer.
  { id: 'back', ctx: G, keys: ['escape'], label: 'tui.k.back' },
  { id: 'log', ctx: G, keys: [], label: 'tui.k.log', desc: 'tui.d.log' }, // the palette's activity row, /log
  { id: 'help', ctx: G, keys: ['?'], label: 'tui.k.help', desc: 'tui.d.help' },
  { id: 'reportBug', ctx: G, keys: [], label: 'feedback.bug', desc: 'feedback.bug.d' },
  { id: 'suggestIdea', ctx: G, keys: [], label: 'feedback.idea', desc: 'feedback.idea.d' },
  { id: 'askQuestion', ctx: G, keys: [], label: 'feedback.question', desc: 'feedback.question.d' },
  { id: 'quit', ctx: G, keys: [], label: 'tui.k.quit', desc: 'tui.d.quit' }, // /quit, ^c ^c
]

// duckdock's own / commands in the composer (besides /compact), by the binding each runs; its desc (else label) describes it.
export const SLASH: Record<string, string> = {
  model: 'model',
  plan: 'planMode',
  retry: 'retry',
  copy: 'copyLast',
  run: 'run',
  usage: 'usage',
  todos: 'todos',
  queue: 'queue',
  tasks: 'tasks',
  new: 'newChat',
  rename: 'rename',
  remove: 'removeChat',
  snooze: 'snooze',
  done: 'markDone',
  back: 'bringBack',
  native: 'native',
  shell: 'shell',
  'shell-new': 'shellNew',
  import: 'import',
  remote: 'remote',
  host: 'hostInfo',
  trust: 'trust',
  editor: 'editor',
  expand: 'expand',
  export: 'exportMd',
  log: 'log',
  keys: 'help',
  'report-bug': 'reportBug', // not /bug: Claude Code has its own
  'suggest-idea': 'suggestIdea',
  'ask-question': 'askQuestion',
  quit: 'quit',
  checks: 'checks',
  'stack-below': 'stackDown',
  'stack-above': 'stackUp',
  move: 'moveWs',
  fetch: 'gitFetch',
  pull: 'gitPull',
  push: 'gitPush',
  fork: 'forkTab',
  'fork-ws': 'forkWs',
  'fork-host': 'forkHost',
  reset: 'rewind',
  handoff: 'handoffPlan',
  sub: 'sub',
  subs: 'subs',
  return: 'subReturn',
  write: 'subWrite',
  read: 'subRead',
  parent: 'subParent',
  btw: 'btw',
  review: 'review',
  'review-turn': 'reviewTurn',
  findings: 'findings',
  deliver: 'deliver',
  discard: 'discard',
  factory: 'factory',
  board: 'board',
  routines: 'automations',
  flock: 'helpers',
  labs: 'labs',
  accounts: 'accounts',
  devices: 'devices',
  archive: 'archive',
  terminals: 'terminals',
  groups: 'groups',
  kits: 'kits',
  env: 'env',
  permissions: 'permissions',
  subchats: 'subchats',
  statusline: 'statusline',
  prefs: 'prefs',
  top: 'top',
  search: 'search',
  latest: 'bottom', // the transcript's (or the main view's) oldest loaded and newest
}
// Their former names: they run, and no list has them.
const FORMER: Record<string, string> = { automations: 'automations', bots: 'helpers', helpers: 'helpers' }
// The binding that a / command runs, by either name; undefined: not duckdock's own.
export const slashId = (name: string) =>
  Object.hasOwn(SLASH, name) ? SLASH[name] : Object.hasOwn(FORMER, name) ? FORMER[name] : undefined

interface KeyLike {
  name: string
  ctrl: boolean
  meta: boolean
  shift: boolean
  sequence: string
}
// A Russian layout's letter as the Latin one on the same key (a terminal sends only the character), so bindings
// and y/n answers work on either layout; text typed into the composer stays as typed. Its punctuation keys too, so
// on a Latin layout . , also act as / ?.
const RU = 'йцукенгшщзфывапролдячсмить',
  EN = 'qwertyuiopasdfghjklzxcvbnm'
const RU_P = 'хъжэбюёХЪЖЭБЮЁ.,',
  EN_P = '[];\',.`{}:"<>~/?'
export function latin(c: string) {
  const p = RU_P.indexOf(c)
  if (p >= 0) return EN_P[p]!
  const i = RU.indexOf(c.toLowerCase())
  return i < 0 ? c : c === c.toLowerCase() ? EN[i]! : EN[i]!.toUpperCase()
}
// "j", "J", "?", "ctrl+x", "shift+tab", "return", "space", ...: printable keys by what they type.
export function keyId(k: KeyLike): string {
  if (k.ctrl) return `ctrl+${k.name > '\x7f' ? latin(k.name) : k.name}` // kitty names it by the layout
  // kitty's alternate keys: alt+shift+1 is named "1" with "!" as its text; the text is the key (M-! not M-1)
  if (k.meta) {
    const ch =
      k.shift && k.sequence.length === 1 && k.sequence > ' '
        ? latin(k.sequence)
        : k.shift && k.name.length === 1
          ? latin(k.name).toUpperCase()
          : k.name
    return `meta+${ch}`
  }
  // esc then a punctuation key (alt+! M-[ in most terminals) comes unnamed
  if (!k.name && k.sequence.length === 2 && k.sequence[0] === '\x1b' && k.sequence[1]! > ' ')
    return `meta+${latin(k.sequence[1]!)}`
  if (k.name === 'tab' && k.shift) return 'shift+tab'
  return k.sequence.length === 1 && k.sequence > ' ' && k.sequence !== '\x7f' ? latin(k.sequence) : k.name
}

const SHOW: Record<string, string> = {
  down: '↓',
  up: '↑',
  left: '←',
  right: '→',
  return: 'enter',
  escape: 'esc',
  pagedown: 'pgdn',
  pageup: 'pgup',
  'shift+tab': 'S-tab',
}
const showKey = (k: string) =>
  SHOW[k] ?? (k.startsWith('ctrl+') ? `^${k.slice(5)}` : k.startsWith('meta+') ? `M-${k.slice(5)}` : k)
// What the footer shows for a binding.
export const keyText = (b: Binding) => b.show ?? showKey(b.keys[0]!)
// What ? lists: the keys, less `skip`.
const shownKeys = (b: Binding, skip: string[] = []) =>
  b.show
  ?? b.keys
    .filter((k) => !skip.includes(k))
    .map(showKey)
    .join(' ')
// The ? list of a context: a global binding without the keys the context takes for itself (the composer: every
// printable one, which types there); one left with none (or none to begin with: a / command) is not listed.
export const helpKeys = (table: Binding[], ctx: Ctx) => {
  const own = [
    ...table.filter((b) => b.ctx.includes(ctx)).flatMap((b) => b.keys),
    ...(ctx === 'chats' ? table.flatMap((b) => b.keys).filter((k) => k.length === 1) : []),
  ]
  return forCtx(table, ctx).flatMap((b) => {
    const keys = shownKeys(b, b.ctx.includes(ctx) ? [] : own)
    return keys ? [{ b, keys }] : []
  })
}

// Bindings for a key in a context: that context's first, then also's (the list the main view shows: its verbs act
// there too), then global ones; a meta key matches anywhere.
export function matches(table: Binding[], ctx: Ctx, id: string, also?: Ctx): Binding[] {
  const has = (b: Binding) => b.keys.includes(id)
  const local = table.filter((b) => has(b) && b.ctx.includes(ctx))
  const side = also ? table.filter((b) => has(b) && !b.ctx.includes(ctx) && b.ctx.includes(also)) : []
  const rest = table.filter(
    (b) => has(b) && !local.includes(b) && !side.includes(b) && (b.ctx.includes('global') || id.startsWith('meta+')),
  )
  return [...local, ...side, ...rest]
}

// Runs the first binding whose action takes the key; an action returns false to pass (e.g. y with no approval).
export function dispatch(
  table: Binding[],
  ctx: Ctx,
  id: string,
  run: (b: Binding) => boolean | void,
  also?: Ctx,
): boolean {
  return matches(table, ctx, id, also).some((b) => run(b) !== false)
}

// Keys a context shows: its own, then global ones.
const forCtx = (table: Binding[], ctx: Ctx) => [
  ...new Set([...table.filter((b) => b.ctx.includes(ctx)), ...table.filter((b) => b.ctx.includes('global'))]),
]

// The key router. Two zones, tab between them. The composer always types: a printable key is its, and of the rest
// only tab, ^k, ^o, ^s, page up/down, a bound meta key (alt+1: a chat tab) and, with nothing typed, ← → ^d are verbs; its
// line editing (^a ^e ^u ^w) keeps the other ctrl keys. A list (or the main view) runs the verb its focused context binds
// to a key; a printable key no verb takes opens the composer with it. Esc: interrupt a running turn, else from a list
// back to the composer, else (a draft) esc again within ESC_AGAIN clears it (a popup's esc is the popup's). ^c clears
// a draft on screen from any focus, else asks for a second ^c within QUIT_AGAIN to quit.
export const QUIT_AGAIN = 2000
export interface Mode {
  escAt: number
  quitAt: number
}
type Route = 'quit' | 'quitArm' | 'clear' | 'clearArm' | 'paste' | 'input' | 'interrupt' | 'compose' | 'verb'
const COMPOSER_VERBS = [
  'tab',
  'shift+tab',
  'ctrl+k',
  'ctrl+f',
  'ctrl+g',
  'ctrl+o',
  'ctrl+s',
  'ctrl+]',
  'pageup',
  'pagedown',
]
const keyOf = (c: string) => (c === ' ' ? 'space' : latin(c))
// ch: what the key types ("" for none); text: the composer on screen holds some; working: the chat is mid-turn.
// also: the list the main view shows (matches).
export function route(
  m: Mode,
  o: { focus: Ctx | 'composer'; id: string; ch: string; text: boolean; working: boolean; now: number; also?: Ctx },
): Route {
  if (o.id === 'ctrl+c') {
    if (o.text) return ((m.quitAt = 0), 'clear')
    if (m.quitAt > 0 && o.now - m.quitAt < QUIT_AGAIN) return 'quit'
    return ((m.quitAt = o.now), 'quitArm')
  }
  if (o.id === 'escape') {
    if (o.working) return ((m.escAt = 0), 'interrupt')
    if (o.focus !== 'composer' || !o.text) return ((m.escAt = 0), 'verb')
    if (m.escAt > 0 && o.now - m.escAt < ESC_AGAIN) return ((m.escAt = 0), 'clear')
    return ((m.escAt = o.now), 'clearArm')
  }
  if (o.focus === 'composer') {
    if (o.id === 'ctrl+v') return 'paste'
    if (COMPOSER_VERBS.includes(o.id) || (o.id.startsWith('meta+') && matches(KEYS, 'chats', o.id).length))
      return 'verb'
    return !o.text && (o.id === 'left' || o.id === 'right' || o.id === 'ctrl+d') ? 'verb' : 'input'
  }
  if (!o.ch) return 'verb'
  return matches(KEYS, o.focus, keyOf(o.ch), o.also).length ? 'verb' : 'compose'
}
// A question's letter (a destructive or trust y among them) counts only CONFIRM_DELAY ms or more after it opened;
// an early one is ignored; any other key says no.
export const CONFIRM_DELAY = 400
// each answer's word on the prompt (always names its scope there)
export const ASK_WORD = {
  allow: 'tui.ask.yes',
  deny: 'tui.ask.no',
  stop: 'tui.ask.noStop',
  never: 'tui.ask.never',
} as const satisfies Record<Exclude<Answer, 'always'>, MsgKey>

// Who asks for what: the approval prompt's question. chat: another chat's request, with the key that answers it (key:
// ! from a list, M-! from the composer; here: the one on screen under the workspaces panel, with enter); more: how
// many others wait besides it.
export function question(o: { agent: AgentId; tool: string; input: unknown }): string {
  const agent = agentName(o.agent),
    what = summary(o.input)
  return o.tool === 'Bash'
    ? t('tui.ask.run', { agent, what })
    : t('tui.ask.use', { agent, tool: toolLabel(o.tool), what })
}
export function asks(o: {
  agent: AgentId
  tool: string
  input: unknown
  text?: string
  chat?: string
  more?: number
  here?: boolean
  key?: string
}): string {
  const q = o.text ?? question(o) // text: an agent's question's
  if (o.chat)
    return `${MARK_LOOK.input.glyph} ${o.chat}: ${q} — ${o.here ? t('tui.ask.enter') : t('tui.ask.jump', { key: o.key ?? '!' })}${o.more ? ` (+${o.more})` : ''}`
  return `${MARK_LOOK.input.glyph} ${q}`
}
// What the question leaves out, for deciding without the chat: a command in full (its lines joined), an edit's or
// write's size; "" when the question already says it all.
export function askDetail(tool: string, input: unknown): string {
  const o = (input ?? {}) as Record<string, unknown>
  if (typeof o.command === 'string') {
    const full = o.command.trim().replace(/\s*\n\s*/g, ' ⏎ ')
    return full === summary(input) ? '' : `$ ${full}`
  }
  const ch = changeOf(tool, input)
  if (!ch?.lines.length) return ''
  return ch.write
    ? tn('tool.wrote', ch.lines.length, { path: ch.path })
    : t('tool.updated', { path: ch.path, adds: tn('tool.adds', ch.add), dels: tn('tool.dels', ch.del) })
}

// The textarea's cursor as an index into its plainText: cursorOffset counts its columns (中 is 2, a newline 1).
export const caret = (ta: { cursorOffset: number; getTextRange(from: number, to: number): string }) =>
  ta.getTextRange(0, ta.cursorOffset).length

// Add project: the typed path's directory (listed with fs.list) and the part after it (filters that list).
// Anything not starting with / or ~ filters the home directory.
// Pasted text for a one-line query: its line breaks a space, no control characters.
export const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, ' ').replace(/[\x00-\x1f\x7f]/g, '')
export function pathParts(q: string): { dir: string; tail: string } {
  const i = q.lastIndexOf('/')
  if (!q.startsWith('/') && !q.startsWith('~')) return { dir: '~/', tail: q }
  return i < 0 ? { dir: '~', tail: '' } : { dir: q.slice(0, i + 1), tail: q.slice(i + 1) }
}

// "/a/b" -> "/a/", "/a" -> "/"; the root has none. Under home it's written ~/.
export function parentDir(path: string, home?: string): string | undefined {
  if (path === '/') return
  const up = `${path.replace(/\/+$/, '').replace(/\/[^/]*$/, '')}/`
  return home && (up + '/').startsWith(`${home}/`) && up.length > home.length ? `~${up.slice(home.length)}` : up
}

// One line: parts joined by two spaces, dropped from the end until `last` fits after them.
export function fit(parts: string[], w: number, last = ''): string {
  const out = [...parts]
  const line = () => [...out, last].filter(Boolean).join('  ')
  while (out.length && width(line()) > w) out.pop()
  return cut(line(), w)
}

// Terminal columns: CJK and emoji take two. cut keeps whole graphemes (a flag or a family emoji is one).
export const width = (s: string) => Bun.stringWidth(s)
const graphemes = new Intl.Segmenter()
export function cut(s: string, n: number): string {
  if (n <= 0) return ''
  if (width(s) <= n) return s
  let out = '',
    w = 0
  for (const { segment } of graphemes.segment(s)) {
    const g = width(segment)
    if (w + g > n - 1) break
    out += segment
    w += g
  }
  return `${out}…`
}
// cut from the left: "…/app/ui" keeps a long dir's end, the part next to the file.
export function cutStart(s: string, n: number): string {
  if (n <= 0) return ''
  if (width(s) <= n) return s
  const gs = [...graphemes.segment(s)].map((x) => x.segment)
  let out = '',
    w = 0
  for (let i = gs.length - 1; i >= 0 && w + width(gs[i]!) <= n - 1; i--) ((out = gs[i]! + out), (w += width(gs[i]!)))
  return `…${out}`
}

// The workspaces column: a third of the width (28-44), full height. The composer lives in the chat view; only the
// status line spans the bottom.
export const sideCols = (cols: number) => Math.min(44, Math.max(28, Math.round(cols / 3)))

// First visible row of a list `height` rows tall that keeps `sel` in view, centred where possible.
// A menu's selected row: by id once picked from a live list (a gone row is -1, nothing; home: the first row that
// runs), else by index. A menu's first row that nothing runs and every query shows (the message group's heading and
// notes) is not where its selection starts: the first row after them is. A group's heading is never selected: the row
// after it is.
export const selAt = (
  m: { idx: number; sel?: string; home?: true },
  items: { id?: string; sticky?: boolean; run?: unknown; head?: true }[],
) => {
  if (m.sel !== undefined) {
    const i = items.findIndex((x) => x.id === m.sel)
    return i >= 0 || !m.home ? i : items.findIndex((x) => !!x.run)
  }
  const i =
      m.idx
      || Math.max(
        0,
        items.findIndex((x) => !x.sticky || !!x.run),
      ),
    row = items.findIndex((x, n) => n >= i && !x.head)
  return row < 0 ? i : row
}
export const windowStart = (sel: number, count: number, height: number) =>
  Math.max(0, Math.min(sel - Math.floor(height / 2), count - height))

// The chat's status line under the composer: plan mode, new settings and MCP trouble first, then the human's fields
// (/statusline; by default model and effort, background tasks, the task list's progress, context, 5h and week limits
// with their resets, cost, chat age). Segments drop from the right until the line fits width (joined by SEP).
export interface Seg {
  text: string
  level: string
} // level: "", "warn", "err", "plan", "accent" (or main.tsx's "shell")
export const SEP = ' · '
// The status line's gauge: n ticks, ▮ lit, · the rest, in its segment's one colour.
const bar = (pct: number, n = 5) => {
  const k = Math.round((Math.max(0, Math.min(100, pct)) / 100) * n)
  return `▕${'▮'.repeat(k)}${'·'.repeat(n - k)}▏`
}
export function statusSegs(
  o: {
    fields: readonly StatusField[] // the human's order (prefs.ts readStatusLine), after the warnings
    model?: string
    effort?: string
    windows: UsageWindow[]
    createdAt: number
    context?: ContextUsage
    cost?: number
    tokens?: number // the chat's, summed over its turns (usage.ts spentOf)
    agent?: string
    host?: string
    permission?: PermissionMode
    branch?: string // the workspace's branch, PR and diff (chat.tsx wsInfo)
    now: number
    bg?: number
    plan?: boolean
    box?: string // where its commands run, if not on its host as they are (client/box/box.ts boxPickName)
    boxDown?: boolean // that host is down: they fail
    newSettings?: boolean // Session.newSettings
    mcp?: string[] // Session.mcp's servers: down or waiting for a sign-in (the palette restarts or signs in)
    todos?: TodoItem[]
  },
  w: number,
): Seg[] {
  const todo = o.todos && todoCount(o.todos)
  const gauge = (pct: number) => (w >= 60 ? bar(pct) : '')
  const one = (text: string | undefined | false, level = ''): Seg[] => (text ? [{ text, level }] : [])
  const by: Record<StatusField, () => Seg[]> = {
    model: () => one(o.model && (o.effort ? `${o.model} ${o.effort}` : o.model)),
    bg: () => one(!!o.bg && `${MARK_LOOK.bg.glyph} ${tn('tasks.count', o.bg)}`),
    todos: () =>
      one(
        todo && `${TODO_GLYPH.pending} ${todo.done}/${todo.total}`,
        o.todos?.some((x) => x.status === 'active') ? 'accent' : '', // accent while one is in progress
      ),
    context: () =>
      o.context
        ? one(`${t('tui.ctx')} ${gauge(ctxPct(o.context))}${ctxPct(o.context)}%`, ctxLevel(ctxPct(o.context)))
        : [],
    limits: () =>
      primaryWindows(o.windows).flatMap((win): Seg[] =>
        win.usedPercent !== null
          ? one(
              `${windowLabel(win.label, true)} ${gauge(win.usedPercent)}${win.usedPercent}%${win.resetsAt ? ` ${span(win.resetsAt - o.now)}` : ''}`,
              limitLevel(win, o.now),
            )
          : [],
      ),
    cost: () => one(!!o.cost && usd(o.cost)),
    age: () => one(span(o.now - o.createdAt)),
    agent: () => one(o.agent),
    host: () => one(o.host),
    permission: () => one(o.permission && t(`perm.${o.permission}`), o.permission === 'bypass' ? 'warn' : ''),
    branch: () => one(o.branch),
    tokens: () => one(!!o.tokens && `${tokens(o.tokens)} ${t('tui.tokens')}`),
  }
  // the warnings first, whatever the fields
  const segs: Seg[] = [
    ...one(o.plan && t('chat.plan'), 'plan'),
    ...one(o.box, o.boxDown ? 'warn' : 'accent'),
    ...one(o.newSettings && t('chat.newSettings'), 'warn'),
    ...one(!!o.mcp?.length && `! MCP ${o.mcp!.join(', ')}`, 'warn'),
    ...o.fields.flatMap((f) => by[f]()),
  ]
  while (segs.length > 1 && width(segs.map((x) => x.text).join(SEP)) > w) segs.pop()
  return segs.length === 1 && width(segs[0]!.text) > w ? [{ ...segs[0]!, text: cut(segs[0]!.text, w) }] : segs
}

// The terminal title from each chat's mark (store.ts chatMark). Chats working lead the title, after the spinner's
// frame-th step. board: the posts tagging the human unseen on the boards not open (Project.boardYou), before and
// now: more of them ring. A chat's call to the human is client/attention.ts.
export const shortVer = (v: string) => v.split('+')[0]! // VERSION less its build id
const VER = `duckdock ${shortVer(VERSION)}`
export function titleOf(marks: Map<string, Mark | undefined>, frame = 0, board?: { was?: number; now: number }) {
  const n = (m: Mark) => [...marks.values()].filter((x) => x === m).length
  const working = n('working')
  const title = [
    working && `${SPIN[frame % SPIN.length]} ${working}`,
    VER,
    n('input') && `! ${n('input')}`,
    n('unread') && `● ${n('unread')}`,
    board?.now && `${t('tui.k.board')} ${board.now}`,
  ]
    .filter(Boolean)
    .join(' · ')
  return { title, ring: board?.was !== undefined && board.now > board.was, working }
}

// The chat tab bar: ` n m title │` per tab (n: the digit opening it, m: its mark, one column each), then ` + `.
// Titles are cut to TAB_MAX, so one long title does not take the row, then to the longest that lets every tab fit,
// down to TAB_MIN columns; past that only a window of tabs around the open one shows, with how
// many are hidden on each side (` ‹ N m `, ` m N › `) and their most urgent mark, so a chat waiting off the bar
// still shows. Too narrow even for the open tab alone: its title is cut further.
const TAB_MIN = 8,
  TAB_MAX = 28
const tabW = (title: string) => width(title) + 7
const moreW = (n: number, m?: Mark) => (n ? String(n).length + 4 + (m ? 2 : 0) : 0)
interface TabBar {
  shown: { i: number; title: string }[]
  left: number
  right: number
  leftMark?: Mark
  rightMark?: Mark
}
function tabBar(tabs: { title: string; mark?: Mark }[], open: number, w: number): TabBar {
  const n = tabs.length
  const top = (xs: typeof tabs) => MARKS.find((m) => xs.some((x) => x.mark === m))
  const bar = (cap: number, from: number, to: number): TabBar => ({
    shown: tabs.slice(from, to).map((x, j) => ({ i: from + j, title: cut(x.title, cap) })),
    left: from,
    right: n - to,
    leftMark: top(tabs.slice(0, from)),
    rightMark: top(tabs.slice(to)),
  })
  const size = barW
  if (!n) return bar(0, 0, 0)
  for (let cap = Math.min(TAB_MAX, Math.max(TAB_MIN, ...tabs.map((x) => width(x.title)))); cap >= TAB_MIN; cap--) {
    const b = bar(cap, 0, n)
    if (size(b) <= w) return b
  }
  const at = Math.max(0, Math.min(n - 1, open))
  let from = at,
    to = at + 1
  for (let grew = true; grew;) {
    grew = false
    if (to < n && size(bar(TAB_MIN, from, to + 1)) <= w) (to++, (grew = true))
    if (from > 0 && size(bar(TAB_MIN, from - 1, to)) <= w) (from--, (grew = true))
  }
  const b = bar(TAB_MIN, from, to)
  const over = size(b) - w
  return over > 0 ? bar(Math.max(1, width(b.shown[0]!.title) - over), from, to) : b // over: only the open tab shows
}

// A form's choices on one line, ` a  [b]  c `, w columns: too many, a window around the picked one, `‹ ` / ` ›` where
// some are hidden, so the pick always shows.
// names: a choice's shown word, where it differs from its value.
export function choiceLine(
  choices: string[],
  sel: string | undefined,
  w: number,
  names?: Record<string, string>,
): string {
  const tok = choices.map((c) => (c === sel ? `[${names?.[c] ?? c}]` : ` ${names?.[c] ?? c} `))
  const line = (from: number, to: number) =>
    `${from ? '‹ ' : ''}${tok.slice(from, to).join(' ')}${to < tok.length ? ' ›' : ''}`
  if (width(line(0, tok.length)) <= w) return line(0, tok.length)
  let from = Math.max(0, choices.indexOf(sel ?? '')),
    to = from + 1
  for (let grew = true; grew;) {
    grew = false
    if (to < tok.length && width(line(from, to + 1)) <= w) (to++, (grew = true))
    if (from > 0 && width(line(from - 1, to)) <= w) (from--, (grew = true))
  }
  return cut(line(from, to), w)
}

const barW = (b: TabBar) =>
  b.shown.reduce((s, x) => s + tabW(x.title), 3) + moreW(b.left, b.leftMark) + moreW(b.right, b.rightMark) // 3: ` + `

// The chat view's top border: `┌─`, head, the tab bar, `─` to fill, ` info ` (dim), `─┐`, w columns in all. The
// tabs win the width: the info is cut first, gone under 4 columns, and at least one `─` stays before it.
export function tabBorder(tabs: { title: string; mark?: Mark }[], open: number, head: string, info: string, w: number) {
  const room = Math.max(0, w - 4 - width(head))
  const b = tabBar(tabs, open, room - 1)
  const left = room - barW(b),
    i = left >= 7 ? cut(info, left - 3) : ''
  return { b, info: i, fill: Math.max(0, left - (i ? width(i) + 2 : 0)) }
}

// The transcript's scroll thumb on the chat view's right border: `size` rows from row `at` of the `view` rows shown
// of `content`; none when it all fits.
export function thumb(top: number, content: number, view: number) {
  if (view <= 0 || content <= view) return undefined
  const size = Math.max(1, Math.round((view * view) / content))
  return { at: Math.round((Math.min(top, content - view) / (content - view)) * (view - size)), size }
}
// The scrollTop a click or drag on that border's row `row` (of the view's) asks for.
export const edgeTop = (row: number, content: number, view: number) =>
  Math.round(Math.min(1, Math.max(0, row / Math.max(1, view - 1))) * Math.max(0, content - view))
// How far down the transcript is, in percent; none when it fits or at the bottom (atEnd's row before it too).
export const scrollPct = (top: number, content: number, view: number) =>
  content <= view || top >= content - view - 1 ? undefined : Math.round((top / (content - view)) * 100)
// The chat view's line under the transcript, `├──…── 42% · ↓ 7 new · G ─┤`, w columns: the position and the
// new-below marker right-aligned, the marker kept (cut) when both do not fit.
export function footBorder(pos: string, marker: string, w: number) {
  const room = w - 6 // the corners, a dash each side, the spaces around the text
  if (pos && marker && width(pos) + 3 + width(marker) > room) pos = ''
  if (marker) marker = room >= 3 ? cut(marker, room) : ''
  if (pos && width(pos) > room) pos = ''
  const text = width(pos) + (pos && marker ? 3 : 0) + width(marker)
  return { pos, marker, fill: Math.max(0, w - 3 - (text ? text + 2 : 0)) }
}

// The tab to open when the open one `k` goes: the next, else the previous.
export const neighbour = (keys: string[], k: string): string | undefined => {
  const i = keys.indexOf(k)
  return i < 0 ? undefined : (keys[i + 1] ?? keys[i - 1])
}

// Where a chat's transcript is read, kept while another chat or a panel shows: the entry at its top and the rows
// into it (scrolled past its start; negative: above it). None: at the bottom, following. Rows are the content's.
interface Anchor {
  id: string
  off: number
}
export interface Placed {
  id: string
  y: number
  height: number
}
export const anchorOf = (entries: Placed[], top: number): Anchor | undefined => {
  const x = entries.find((e) => e.y + e.height > top)
  return x && { id: x.id, off: top - x.y }
}
// The scrollTop showing it again, the page before loaded above or not; none (its entry is gone, or that is the end
// anyway): the bottom.
export function restoreTop(a: Anchor | undefined, entries: Placed[], max: number): number | undefined {
  const x = a && entries.find((e) => e.id === a.id)
  const top = x ? Math.max(0, x.y + a!.off) : max
  return top < max - 1 ? top : undefined
}
// The ↓ N new marker's N: entries after the last one seen at the bottom.
export const newBelow = (seqs: number[], seen: number | undefined) =>
  seen === undefined ? 0 : seqs.filter((s) => s > seen).length

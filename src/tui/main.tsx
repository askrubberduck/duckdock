import { writeSync } from 'node:fs'

import {
  createCliRenderer,
  decodePasteBytes,
  type PasteEvent,
  type KeyBinding as TextareaKeyBinding,
  type TextareaRenderable,
  pathToFiletype,
  RGBA,
  stripAnsiSequences,
  SyntaxStyle,
  TargetChannel,
  type BoxRenderable,
  type KeyEvent,
  type MouseEvent,
  type OptimizedBuffer,
  type ScrollBoxRenderable,
} from '@opentui/core'
import { createRoot, useKeyboard, usePaste, useRenderer, useTerminalDimensions } from '@opentui/react'
import pierreDark from '@pierre/theme/themes/pierre-dark.json'
import {
  Component,
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'

import { builtins, slashMatches } from '../app/slash.tsx'
import {
  changedFiles,
  changeTree,
  diffParams,
  fileNote,
  fileOrder,
  watchEdits,
  type ChangedFile,
} from '../client/changes.ts'
import { useCleared } from '../client/cleared.ts'
import { endLogins, findBrowser, hostBrowse, loginLog, type Ask as LoginAsk } from '../client/hostlogin.ts'
import { installCmd, installDone, loginDone, updateCmd, type Installable } from '../client/install.ts'
import { labsTyped } from '../client/labs.ts'
import {
  acceptable,
  blockersOf,
  chainOf,
  epicOf,
  escapable,
  headOf,
  classable,
  classNames,
  classTip,
  laneOf,
  laneOrder,
  needKind,
  needsHuman,
  pipText,
  short,
  standing,
  titleOf,
  toPrOk,
  unownedOf,
} from '../client/lane.ts'
import { reopen, useLastOpen } from '../client/last.ts'
import {
  accessText,
  CHECK_ROLE,
  deviceWhere,
  findingNote,
  MARK_LOOK,
  restartText,
  scriptState,
  spent,
} from '../client/look.ts'
import {
  canSeed,
  creditsText,
  decisionModels,
  modelLabel,
  nextEffort,
  resetText,
  same,
  seedLoadout,
  switchBy,
  usageNote,
  windowLabel,
  type Slot,
} from '../client/models.ts'
import { moveWorkspace } from '../client/move.ts'
import { loginArgv, loginName, LOGINS, nativeCmd, type LoginKind } from '../client/native.ts'
import {
  LABS,
  lastFile,
  PREFS,
  readBell,
  readLabs,
  readLoadout,
  readOpenLinks,
  readTrackers,
  TRACKERS,
  watchLoadout,
  writeLinks,
  writeLoadout,
} from '../client/prefs.ts'
import { defaultPick, diffBases, duration, prOf } from '../client/prs.ts'
import { readyDoc } from '../client/ready.ts'
import { detailId, detailsOf, runningOf, strip, type RunLine } from '../client/running.ts'
import { openState } from '../client/state.ts'
import { nowStep, openTodos, pagerCmd, TODO_GLYPH, todoCount } from '../client/steps.ts'
import {
  ago,
  ANSI,
  asksHuman,
  checkOf,
  checkTitle,
  withChecks,
  canInterrupt,
  changed,
  hasOlder,
  hitPath,
  lastActive,
  loadOlder,
  pinned,
  see,
  imgExt,
  kb,
  connect,
  ctxLevel,
  find,
  flushSeen,
  ctxPct,
  fuzzy,
  getVersion,
  key,
  lastLines,
  loadPrs,
  loadTickets,
  loadUpdates,
  newChat,
  notify,
  outputOf,
  pendingApproval,
  pendingQuestion,
  recall,
  received,
  rows,
  chatMark,
  select,
  selectedRow,
  setupText,
  shownDir,
  span,
  state,
  subscribe,
  tail,
  taskAge,
  tokens,
  waitingAfter,
  windowLevel,
  wsLabel,
  type Key,
  type Mark,
  msg,
  removeProjectText,
  removeWsText,
} from '../client/store.ts'
import { systemRows } from '../client/system.ts'
import { fileOf, linksOfView, parseFile, saveTicket, type Changed, type Rel } from '../client/ticket-edit.ts'
import { briefOf, chatLane, FACTORY_FALLBACK_MS, hasPr, needText, onFactory, usePolled } from '../client/ticket-lane.ts'
import { answerPlan, lineCall as lineCallOf, planOf, toolLabel, type PlanAct } from '../client/tools.ts'
import type { Client } from '../client/types.ts'
import { buildingIn, feed, lastLine, mineOf, onViewEnd, track } from '../client/views.ts'
import { workCards } from '../client/work.ts'
import { liveEvents } from '../hostd/handoff.ts'
import { procStats } from '../hostd/proc.ts'
import { langOf, locale, optionName, setLang, t, tn } from '../i18n/index.ts'
import {
  isV1,
  VERSION,
  AGENTS,
  GATE,
  MAX_IMAGES,
  midTurn,
  PLAN_AGENTS,
  type Project,
  RUNNING,
  type AgentKind,
  type SessionEvent,
  type AgentUsage,
  type ApprovalDecision,
  type Question,
  type HostSystem,
  type DiffCommit,
  type FactoryItem,
  type FactoryReview,
  type Params,
  type Result,
  type ViewState,
  type ScriptState,
  type SettingsView,
  type SlashCommand,
  type ToolStatus,
  type TrustMode,
  type WorkspaceStatus,
  STYLES,
  type Style,
} from '../protocol.ts'
import type { Device } from '../serve/devices.ts'
import { panel } from '../serve/panel.ts'
import type { RemoteStatus } from '../serve/remote-cli.ts'
import {
  createTickets,
  decomposeDraft,
  keyOf as ticketKey,
  onLineOf,
  slugOf,
  type Ticket,
  type Tickets,
  type TicketView,
} from '../tickets.ts'
import {
  clipImage,
  clipText,
  copyText,
  openUrl,
  fileImage,
  freeN,
  imagePaths,
  kept,
  tag,
  tagBefore,
  type Pic,
  type TuiImage,
} from './clip.ts'
import {
  selAt,
  anchorOf,
  askDetail,
  asks,
  attention,
  bar,
  CONFIRM_DELAY,
  cut,
  dispatch,
  ESC_AGAIN,
  edgeTop,
  fit,
  footBorder,
  helpKeys,
  keyId,
  latin,
  keyText,
  KEYS,
  parentDir,
  pathParts,
  neighbour,
  newBelow,
  question,
  restoreTop,
  route,
  scrollPct,
  SLASH,
  SEP,
  shortModel,
  sideCols,
  shortVer,
  caret,
  slashAt,
  statusSegs,
  thumb,
  windowStart,
  type Binding,
  type Ctx,
  type Mode,
  type Placed,
  type Seg,
  type View,
  width,
} from './keys.ts'
import { itemOf, laneLines, optionLine, roundsFor, writesDoc, type LaneData } from './lane.ts'
import { CardLine, PinLine, PlanLine, TaskBox } from './lane.tsx'
import { listing, listingOptions, listings } from './listing.ts'
import { dismissShown, label, shown as noticeShown, take } from './notices.ts'
import { synced } from './synced.ts'
import {
  AskBlock,
  askAnswer,
  C,
  cardsBefore,
  chatNear,
  Click,
  QChip,
  Dispute,
  Duck,
  Entry,
  FileLine,
  LineQuestion,
  Omitted,
  statePip,
  Verdict,
  onTick,
  RemoteLine,
  TODO_FG,
  useLinkClick,
  Working,
  Form,
  MenuList,
  Panel,
  Popup,
  Tabs,
  textRow,
  tree,
  Trust,
  WsInfo,
  wsRows,
  wsStack,
  type Field,
  type Row,
} from './views.tsx'
import { watchdog, watchdogAway } from './watchdog.ts'

// Code colors: the desktop's Shiki theme (pierre-dark), the first tokenColors rule naming the scope.
const shiki = (scope: string) => {
  const fg = pierreDark.tokenColors.find((r) => ([] as string[]).concat(r.scope ?? []).includes(scope))?.settings
    .foreground
  if (!fg) throw new Error(`pierre-dark: no color for ${scope}`)
  return fg
}
const CODE = {
  keyword: shiki('keyword'),
  string: shiki('string'),
  comment: shiki('comment'),
  number: shiki('constant.numeric'),
  constant: shiki('constant'),
  function: shiki('entity.name.function'),
  type: shiki('entity.name.type'),
  operator: shiki('keyword.operator'),
}

procStats.onLost = () => {} // stderr would garble the screen; procStats.polled still counts
// tui.test only: F12 stalls the key queue (queue), blocks the JS loop for 10 s (loop) or for 5 s while suspended with the tty raw, as a pager has it (away).
const STALL = process.env.DUCKDOCK_TEST_STALL
const NEW = () => t('tui.new')
const remotePanel = panel() // /devices: serve --remote's, wherever it runs

// The workspaces list; the main view's: the composer (a chat tab), the changes' file list, the scripts' list, or the
// main view showing a list's row (enter: a workspace's info, a script's log).
type Focus = 'ws' | 'changes' | 'scripts' | 'main' | 'composer'
type Tab = 'chats' | 'changes' | 'scripts' // the main view's tab
// ws: the workspace n just made ("host/id"): esc, or its "no chat" row, leaves it without one.
type FormPop = { k: 'form'; kind: 'new' | 'import'; values: Record<string, string>; focus: number; ws?: string }
// Menus: the palette (^k: chats, workspaces, actions) and its views help (?) and activity (/log), models (/model;
// back: the new-chat form it fills), add (add project; q is the path), checks (c: the workspace PR's CI checks; enter
// opens one), host (H: the machine and its hostd, logins, installs), usage (/usage: context and plan limits), trust
// (p: the project's trust mode), tickets (T: a new workspace from one).
// up: the popup this one was opened from (a menu's row, a tasks' x): esc goes back to it, its query and row kept.
type Pop = { up?: Pop } & (
  | {
      k: 'menu'
      kind:
        | 'palette'
        | 'help'
        | 'log'
        | 'models'
        | 'add'
        | 'checks'
        | 'host'
        | 'usage'
        | 'todos'
        | 'trust'
        | 'turns'
        | 'tickets'
        | 'factory'
        | 'labs'
        | 'devices'
        | 'findings'
        | 'statuses'
        | 'views'
      q: string
      idx: number
      sel?: string
      back?: FormPop
      host?: string
      project?: string
      how?: 'tab' | 'workspace' | 'reset' | 'review'
      rows?: Item[]
      title?: string
    }
  // One letter picks (see letter); a yes/no question is the lone option y, with no hint. by: the letter that opened it.
  // doc: markdown shown above it (a delivered factory document, a ticket), ↑/↓ scroll it; note: the line over it
  // (default: the factory's). title: the popup's, in place of confirm. ask, dispute, verdict: a line item's open
  // question, open dispute and latest verdict, as its chat shows them (views.tsx); a dispute or verdict scrolls as a doc.
  // card: the head of the approval block (views.tsx AskBlock) the doc is shown in, as the app's: a document to accept,
  // a report to see, the product's decision to confirm.
  | {
      k: 'choose'
      text: string
      opts: Record<string, () => unknown>
      at: number
      hint?: string
      by?: string
      doc?: string
      note?: string
      title?: string
      card?: string
      ask?: FactoryItem['asking']
      dispute?: FactoryItem['dispute']
      verdict?: FactoryItem['verdict']
      verdictBy?: string
      lane?: LaneData
      relist?: (ls: { h: string; r: Result<'factory.list'> }[]) => Promise<Pop>
    }
  | FormPop
  | { k: 'tasks'; idx: number } // /tasks: the chat's background tasks
  | { k: 'rename'; text: string; q: string; save: (v: string) => Promise<unknown> } // l: a workspace label or chat title
  | { k: 'approve'; key: Key; id: string; at: number }
) // !: a chat's approval on the notice line (no popup)
// The popup esc goes back to: up, or the new-chat form a model menu fills.
const parentOf = (p: Pop) => p.up ?? (p.k === 'menu' ? p.back : undefined)
// A menu row; keep: running it leaves the menu open (effort, fast). id: a live list's row, which the selection
// follows (the menu's sel) as rows come and go; a selected row gone selects nothing.
// A choice that scrolls (↑↓ and page keys): its doc, dispute or verdict in a scrollbox (docRef).
const scrolls = (p: Pop) => p.k === 'choose' && (p.doc !== undefined || !!p.dispute || !!p.verdict)
type Item = {
  left: string
  right: string
  run?: () => unknown
  keep?: boolean
  fg?: string
  glyph?: [string, string]
  add?: () => unknown
  view?: () => unknown
  id?: string
}

// Activity log (/log): every RPC this TUI made, with its host and outcome, and script exits.
// Notices too (notices.ts), taken on each store change.
const activity: string[] = []
function pushActivity(line: string) {
  activity.push(`${new Date().toTimeString().slice(0, 8)} ${line}`)
  if (activity.length > 500) activity.shift()
}
function logActivity(line: string) {
  pushActivity(line)
  changed()
}
subscribe(() => take(pushActivity))

// "p:host/projectId" or "w:host/workspaceId" (a workspaces panel row) -> what it points at.
function place(id: string | undefined) {
  if (!id) return
  const i = id.lastIndexOf('/')
  const h = state.hosts.find((x) => x.name === id.slice(2, i))
  const w = id[0] === 'w' ? h?.workspaces.find((x) => x.id === id.slice(i + 1)) : undefined
  const p = h?.projects.find((x) => x.id === (w ? w.projectId : id.slice(i + 1)))
  return h && p ? { h, p, w } : undefined
}
const wsId = (host: string, id: string) => `w:${host}/${id}`

// Diff and script loads wait this long after the selection last changed.
const LOAD_DELAY = 150
const SEE_DELAY = 1500
const NONE: SessionEvent[] = []
const COMPOSER_MAX = 6
// The rows a multi-line input's text takes, wrapped. (virtualLineCount stops at the rows already shown.)
const textRows = (ta: TextareaRenderable) =>
  Math.min(COMPOSER_MAX, Math.max(1, ta.editorView.getTotalVirtualLineCount()))
// Enter sends; alt-enter, shift-enter (kitty keyboard) and ^j insert a newline.
const COMPOSER_KEYS: TextareaKeyBinding[] = [
  { name: 'return', action: 'submit' },
  { name: 'kpenter', action: 'submit' },
  { name: 'return', meta: true, action: 'newline' },
  { name: 'return', shift: true, action: 'newline' },
]
// At the bottom, or the row before it (where the scrollbox follows again).
const atEnd = (b: ScrollBoxRenderable) => b.scrollTop >= b.scrollHeight - b.viewport.height - 1
// The transcript's entries (keyed ev-<seq>), in content rows.
const entries = (b: ScrollBoxRenderable): Placed[] =>
  b.content
    .getChildren()
    .flatMap((c) => (c.id.startsWith('ev-') ? [{ id: c.id, y: c.y - b.content.y, height: c.height }] : []))
const ctxOf = (f: Focus) => (f === 'composer' ? 'chats' : f)
const SLASH_MAX = 8
// The top row's text, scrolled up: halfway to the background (a color matrix's offset column carries C.bg).
const FADE = (({ r, g, b }) => new Float32Array([0.5, 0, 0, r / 2, 0, 0.5, 0, g / 2, 0, 0, 0.5, b / 2, 0, 0, 0, 1]))(
  RGBA.fromHex(C.bg),
)
// Shell mode: the draft starts with "!" (typed, pasted or kept from before), which the composer does not show.
const isShell = (d: string | undefined) => !!d?.startsWith('!')
const unbang = (d: string) => d.replace(/^!/, '')
const slashCache = new Map<Key, SlashCommand[]>() // shown while a fresh list loads
const CHECK = { pass: '✓', fail: '✕', pending: '…', skipped: '–' } as const // a PR check's glyph, coloured by look.ts CHECK_ROLE

function App({ client }: { client: Client }) {
  useSyncExternalStore(subscribe, getVersion)
  const r = useRenderer()
  const { width: cols, height: lines } = useTerminalDimensions()
  // A link, as the prefs file's openLinks says (the app's Settings › Open links), else asked; through the host: the
  // open chat's, when remote.
  function openLink(u: string) {
    const host = cur && cur.host.name !== 'local' ? cur.host.name : undefined,
      m = readOpenLinks()
    const ways = linkWays(u, host ? () => run(hostBrowse(host, u, undefined, loginLog)) : undefined)
    if (m === 'host' && host) return ways.h!()
    if (m !== 'ask') return ways.b()
    setPop({
      k: 'choose',
      at: Date.now(),
      text: t('tui.openAsk', { url: u }),
      hint: host ? t('tui.openKeys', { host }) : t('tui.openKeysLocal'),
      opts: ways,
    })
  }
  // The ask's choices by letter: h through the host (when there is one), b the system browser, c the clipboard.
  const linkWays = (u: string, viaHost?: () => unknown) => ({
    ...(viaHost && { h: viaHost }),
    b: () => void openUrl(u).then((ok) => ok || notify(t('tui.openFailed', { url: u }))),
    c: () => run(copyText(u).then(() => notify(t('toast.copied', { text: u })))),
  })
  const links = useLinkClick(openLink)
  // A view (ViewSettings): view.open builds it unless ready, then its port opens from the host (locally, as is).
  // The "views" lab: off, no view shows anywhere (glyphs, v, /views, the palette's).
  const viewsOn = () => readLabs().includes('views')
  const viewsOf = (host: string, project: string) => (viewsOn() ? (findProject(host, project)?.views ?? []) : [])
  const openP = (host: string, p: Params<'view.open'>) =>
    call(host, 'view.open', p).then(({ port }) => {
      const u = `http://localhost:${port}`
      return host === 'local'
        ? openUrl(u).then((ok) => void (ok || notify(t('tui.openFailed', { url: u }))))
        : hostBrowse(host, u, undefined, loginLog)
    })
  const openView = (host: string, p: Params<'view.open'>) => run(openP(host, p))
  // view.run: its end said as the app's toast is (ready, or failed with its log's last line).
  const viewSaid = (name: string, key: string, s: { state: string; log?: string }) =>
    notify(
      s.state === 'failed'
        ? `✕ ${t('view.toastFailed', { name, key, line: lastLine(s.log) })}`
        : `✓ ${t('view.toastReady', { name, key })}`,
    )
  const rebuildP = (host: string, p: Params<'view.run'>, key: string) =>
    call(host, 'view.run', p).then((s) => (viewSaid(p.name, key, s), s))
  const rebuildView = (host: string, p: Params<'view.run'>, key: string) => run(rebuildP(host, p, key))
  // A view each: its name and state, enter opens it, R rebuilds it.
  const viewsPop = (
    title: string,
    rows: { name: string; state?: ViewState['state']; open: () => unknown; rebuild: () => unknown }[],
  ) =>
    setPop({
      k: 'menu',
      kind: 'views',
      q: '',
      idx: 0,
      title,
      rows: rows.map((x) => ({
        left: x.name,
        right: x.state
          ? `${t(`view.${x.state}`).padEnd(10)} ${x.state === 'building' ? t('view.wait') : t('view.open')}`
          : t('view.none'),
        run: x.open,
        add: x.rebuild,
      })),
    })
  // The open chat's workspace's views; this client's own builds give their state (hostd keeps none a client reads).
  const wsViews = () => {
    if (!cur) return false
    const h = cur.host.name,
      ws = cur.session.workspace,
      names = viewsOf(h, ws.projectId)
    if (!names.length) return false
    viewsPop(
      t('view.chooser', { key: ws.name }),
      names.map((name) => ({
        name,
        state: mineOf(h, ws.id, name),
        open: () => void run(track(h, ws.id, name, openP(h, { workspace: ws.id, name }))),
        rebuild: () => void run(track(h, ws.id, name, rebuildP(h, { workspace: ws.id, name }, ws.name))),
      })),
    )
  }
  // Refs mirror focus and pop at once, so keys arriving in one burst (before a render) see the latest.
  const [focus, setFocusState] = useState<Focus>('composer')
  const [access, setAccess] = useState<RemoteStatus | string | null>(null) // /devices' remote access, asked on open; a string: its error
  const [devList, setDevList] = useState<Device[] | string | null>(null) // /devices' paired devices, asked with it
  const [moving, setMoving] = useState<{ to: string; line?: string; missing?: string[] } | null>(null) // /devices' move
  const focusRef = useRef(focus)
  const setFocus = (f: Focus) => setFocusState((focusRef.current = f))
  // What the main view follows: the focused panel or the chat view, or the last one before the main view or the composer.
  const [side, setSide] = useState<View>('chats')
  // The main view's tab, kept while the workspaces list has focus.
  const [mainTab, setMainTab] = useState<Tab>('chats')
  // The main view showing a list's row: that list's verbs act there too (keys.ts matches).
  const alsoOf = (f: Focus) => (f === 'main' && side !== 'chats' ? side : undefined)
  const [pop, setPopState] = useState<Pop | null>(null)
  const popRef = useRef(pop)
  // A popup opened while a menu's row runs (the menu closed then) or a choice's pick runs (the choice still open)
  // remembers that menu or choice as its up. One opened after a load takes its up when the load starts (showTicket).
  const opener = useRef<Pop | null>(null)
  const setPop = (p: Pop | null | ((m: Pop | null) => Pop | null)) => {
    const o = opener.current,
      prev = popRef.current,
      x = typeof p === 'function' ? p(prev) : p
    const nest = !!x && !!o && !x.up && x !== o && (!prev || (prev === o && typeof p !== 'function')) // not an edit of the one open
    setPopState((popRef.current = nest ? { ...x!, up: o! } : x))
  }
  const [filter, setFilter] = useState<{ side: 'ws'; q: string; typing: boolean } | null>(null)
  // Composer drafts, per chat, live outside React state: typing must not re-render the transcript.
  const drafts = useRef(savedDrafts)
  const inputRef = useRef<TextareaRenderable>(null)
  const formRef = useRef<TextareaRenderable>(null) // the new-chat form's first message
  const [formRows, setFormRows] = useState(1)
  const hist = useRef<{ k?: Key; i: number; draft: string; shown: string }>({ i: -1, draft: '', shown: '' }) // see histKey
  // Images waiting to go with each chat's next message, each named by its placeholder in the draft (clip.ts tag);
  // numbered per chat for the session.
  const [atts, setAttsState] = useState(new Map<Key, Pic[]>())
  const attsRef = useRef(atts)
  const setAtts = (k: Key, xs: Pic[]) => setAttsState((attsRef.current = new Map(attsRef.current).set(k, xs)))
  const picN = useRef(new Map<Key, number>())
  // The placeholder goes at the cursor, or at the end of a draft not in the composer (a paste that landed late).
  const attach = (k: Key, img: TuiImage) => {
    const xs = attsRef.current.get(k) ?? []
    if (xs.length >= MAX_IMAGES) return notify(t('attach.many', { n: MAX_IMAGES }))
    if (isShell(drafts.current.get(k))) return notify(t('attach.shell'))
    const ta = selectedRow()?.key === k ? inputRef.current : null
    const text = ta?.plainText ?? drafts.current.get(k) ?? ''
    const n = freeN((picN.current.get(k) ?? 0) + 1, text)
    picN.current.set(k, n)
    setAtts(k, [...xs, { ...img, n }])
    if (ta) ta.insertText(tag(n))
    else drafts.current.set(k, text + tag(n))
  }
  // Rows the composer's text takes (it grows with it, up to COMPOSER_MAX).
  const [inRows, setInRows] = useState(1)
  // Only the slash query is state: plain typing re-renders nothing, "/…" typing the popup.
  const [slashQ, setSlashQ] = useState<string | null>(null)
  const [slashMid, setSlashMid] = useState(false) // the "/" word is not at the start: no duckdock builtins
  const setSlash = (x: ReturnType<typeof slashAt>) => (setSlashQ(x?.q ?? null), setSlashMid(!!x?.from))
  const [bang, setBang] = useState(false) // mirrors isShell(the draft), for the render
  const mainRef = useRef<ScrollBoxRenderable>(null)
  const docRef = useRef<ScrollBoxRenderable>(null) // a choose popup's doc
  const [wsPick, setWsPickState] = useState<string | null>(null)
  const wsPickRef = useRef(wsPick)
  const setWsPick = (id: string | null) => setWsPickState((wsPickRef.current = id))
  const [diffPick, setDiffPick] = useState('') // the changes' pick, client/changes.ts diffParams (a base: b, below)
  const [commits, setCommits] = useState<DiffCommit[]>([]) // the last diff's, for [ ]
  // The changes' picked file, by path (a refresh may list new files before it); none: the first shown. A ref too: keys
  // in one burst see the file the one before picked.
  const [filePath, setFilePathState] = useState<string>()
  const filePathRef = useRef<string>(undefined)
  const setFilePath = (p: string | undefined) => setFilePathState((filePathRef.current = p))
  const [diff, setDiff] = useState<{ for: string; files: ChangedFile[] } | null>(null)
  const [diffTick, setDiffTick] = useState(0) // the diff on screen asked again (watchEdits, back from the editor)
  const [asTree, setAsTree] = useState(false) // the changes' files as a folder tree (t), else flat
  const [folded, setFolded] = useState<{ for: string; paths: Set<string> }>({ for: '', paths: new Set() })
  // Index 0 is setup, then list[i - 1].
  const [scriptIdx, setScriptIdx] = useState(0)
  const [scripts, setScripts] = useState<{ for: string; list: ScriptState[] | null; err: string } | null>(null)
  const [logs, setLogs] = useState<Record<string, string>>({})
  const [trust, setTrust] = useState<{ for: string; v: SettingsView } | null>(null)
  // Diff highlighting: OpenTUI's bundled tree-sitter grammars (js/ts/tsx/markdown/zig); other files get +/- colors and plain C.text.
  const syntax = useMemo(
    () =>
      SyntaxStyle.fromStyles(
        {
          default: { fg: C.text },
          keyword: { fg: CODE.keyword },
          string: { fg: CODE.string },
          comment: { fg: CODE.comment, italic: true },
          number: { fg: CODE.number },
          boolean: { fg: CODE.number },
          constant: { fg: CODE.constant },
          function: { fg: CODE.function },
          type: { fg: CODE.type },
          operator: { fg: CODE.operator },
          // Markdown: a scope falls back only to its first segment ("markup"), so the dotted ones are spelled out.
          ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`markup.heading.${n}`, { fg: C.bright, bold: true }])),
          'markup.heading': { bold: true }, // a table's header row
          'markup.strong': { bold: true },
          'markup.italic': { italic: true },
          'markup.raw': { fg: C.ok },
          'markup.raw.block': { fg: C.ok },
          'markup.link': { fg: C.link, underline: true },
          'markup.link.url': { fg: C.link, underline: true },
          'markup.list': { fg: C.dim },
          'markup.quote': { fg: C.dim, italic: true },
        },
        r.nativeScene,
      ),
    [r],
  )

  const run = (p: Promise<unknown>) => p.catch((e) => notify(`✕ ${e?.message ?? e}`))
  const call: Client['call'] = (host, m, p) => client.call(host, m, p)

  // Selection: the workspaces row (picked, else the selected chat's workspace, else the first row) scopes the
  // chat tabs, in creation order (stable: a tab never moves), a reviewer's or inspector's right after the chat it checks.
  const q = filter?.q.toLowerCase() ?? ''
  const wsList = wsRows(q)
  const chatsOf = (k: string | undefined) => {
    const p = place(k)
    return p
      ? withChecks(
          p.h.sessions
            .filter((s) => (p.w ? s.workspace.id === p.w.id : s.workspace.projectId === p.p.id))
            .sort((a, b) => a.createdAt - b.createdAt),
          (s) => s,
        ).map((s) => ({ s, k: key(p.h.name, s.id), h: p.h }))
      : []
  }
  const chatKeys = (k: string | undefined): Key[] => chatsOf(k).map((x) => x.k)
  // From live state (the store, wsPickRef): a key handler compares it with this render's (see stale).
  const selection = () => {
    const ids = wsRows(q).flatMap((x) => (x.id ? [x.id] : []))
    const sel = selectedRow(),
      pick = wsPickRef.current
    const selWs = sel && wsId(sel.host.name, sel.session.workspace.id)
    const wsCur = pick && ids.includes(pick) ? pick : selWs && ids.includes(selWs) ? selWs : ids[0]
    return { ids, sel, wsCur, cur: sel && chatKeys(wsCur).includes(sel.key) ? sel : undefined }
  }
  const { ids: wsIds, sel, wsCur } = selection()
  const at = place(wsCur)
  const chats = chatKeys(wsCur)
  const cur = sel && chats.includes(sel.key) ? sel : undefined
  const plan = !!cur?.session.plan && !bang // plan mode tints the composer; a ! line goes to the shell
  // The workspaces panel shows the workspace's tab (a chat, or its details on w when it has none), a project row its
  // trust page.
  const view: View =
    focus === 'composer'
      ? 'chats'
      : focus === 'main'
        ? side
        : focus !== 'ws'
          ? focus
          : at?.w && mainTab !== 'chats'
            ? mainTab
            : at?.w && chats.length
              ? 'chats'
              : 'ws'
  // The chat open last in each workspaces row, reopened on coming back to it (this run only).
  const lastChat = useRef(new Map<string, Key>())
  useEffect(() => void (wsCur && cur && lastChat.current.set(wsCur, cur.key)), [wsCur, cur?.key])
  // Tabs but none open (its chat was removed, here or elsewhere): open one, as on coming back.
  useEffect(() => void (!cur && wsCur && chats.length && pickWs(wsCur)), [cur?.key, wsCur, chats.join()])
  const pending = cur && pendingApproval(cur.key)
  const quest = cur && !pending ? pendingQuestion(cur.key) : undefined
  const thePlan = planOf(pending)
  const evs = cur && state.events.get(cur.key)
  const started = evs?.findLast((e) => e.type === 'turn_start') // the running turn's, while status is working
  const [open, setOpen] = useState(false) // /expand: tool results in full, subagent steps nested
  const cleared = useCleared(evs ?? NONE, open) // /expand shows what came before a clear too
  const nodes = useMemo(() => tree(cleared.events), [cleared.events])
  // The chat's ticket lane (client/ticket-lane.ts): its factory item's run, polled while shown, and the tracker's reading.
  const laneKey = cur ? ticketKey(cur.session.workspace.branch) : undefined,
    laneDep = `${cur?.key}/${laneKey}`
  const [laneList, laneBump] = usePolled(
    cur && laneKey && cur.host.connected
      ? () => call(cur.host.name, 'factory.list', { project: cur.session.workspace.projectId })
      : undefined,
    laneDep,
    (load) => onFactory(client, load, cur!.host.name, cur!.session.workspace.projectId),
  )
  const [laneView, setLaneView] = useState<{ dep: string; v: TicketView | null }>()
  useEffect(() => {
    if (!cur || !laneKey) return
    let live = true
    tickets.view(laneKey, findProject(cur.host.name, cur.session.workspace.projectId)?.origin ?? undefined).then(
      (v) => live && setLaneView({ dep: laneDep, v }),
      () => live && setLaneView({ dep: laneDep, v: null }),
    )
    return () => void (live = false)
  }, [laneDep])
  const lv = laneView?.dep === laneDep ? laneView.v : null
  const laneTicket = lv && { title: lv.ticket.title, body: lv.body, read: lv.fetchedAt }
  const lane0 = cur ? chatLane(cur.session, laneList, laneTicket) : null,
    laneItem = lane0?.item
  const [laneReviews] = usePolled(
    cur && laneItem && lane0.mine && hasPr(laneItem, lane0.log)
      ? () => call(cur.host.name, 'factory.reviews', { project: laneItem.project, key: laneItem.key })
      : undefined,
    `${laneDep}/${laneItem?.run}`,
  )
  const lane = cur && laneReviews?.length ? chatLane(cur.session, laneList, laneTicket, '', laneReviews) : lane0
  const briefSeq = lane && evs ? briefOf(lane, evs) : undefined // folded: ▸ a line, a click or /expand opens it
  // Messages from other chats waiting for this chat's user (unsent to its agent) among the loaded events, marked.
  const unsent = useMemo(() => {
    // resolved: by any event, a rewound-away one too (as hostd's pendingMessages)
    const done = new Set((evs ?? NONE).flatMap((e) => (e.type === 'message_resolved' ? [e.id] : [])))
    return liveEvents(evs ?? NONE).filter((e) => e.type === 'message' && !done.has(e.id))
  }, [evs])
  const [opened, setOpened] = useState<{ k?: Key; seqs: Set<number> }>({ seqs: new Set() }) // steps opened one by one (a click), this chat's
  const toggleStep = useCallback(
    (seq: number) =>
      setOpened((o) => {
        const seqs = new Set(o.k === cur?.key ? o.seqs : [])
        seqs.has(seq) ? seqs.delete(seq) : seqs.add(seq)
        return { k: cur?.key, seqs }
      }),
    [cur?.key],
  )
  // The transcript on screen is the chat being read (see; not under a popup, another view or a native session:
  // replies then stay unread), and scrolling to its top asks for the page before. Reaching the top does, not
  // staying there.
  // ponytail: polls; the scrollbox emits no scroll event.
  const [away, setAway] = useState(false) // suspended for a native session, shell or editor
  const shownChat = view === 'chats' && cur && !pop && !away ? cur.key : undefined
  // Arrowing through the workspaces panel passes its chats: one is read once the cursor stays on it SEE_DELAY.
  const glance = focus === 'ws'
  useEffect(() => {
    if (!shownChat || !glance) return void see(shownChat ?? null)
    see(null)
    const timer = setTimeout(() => see(shownChat), SEE_DELAY)
    return () => clearTimeout(timer)
  }, [shownChat, glance])
  // The terminal tab: its title counts waiting and unread chats, and the bell (at most every 3 s) calls the user
  // to a chat off screen. Nothing while away: the child owns the terminal. While a chat works its spinner steps
  // in the title alone, from the shared tick (no render per frame).
  const marks = useRef<Map<string, Mark | undefined>>(undefined)
  const titled = useRef(''),
    rang = useRef(0),
    bell = useRef(readBell()),
    spin = useRef<() => void>(undefined) // leaves the tick
  const frame = () => Math.floor(Date.now() / 120)
  const retitle = (s: string) =>
    void (s !== titled.current && !r.isDestroyed && r.setTerminalTitle((titled.current = s)))
  useEffect(() => {
    if (away) return void (spin.current?.(), (spin.current = undefined), (titled.current = ''))
    const next = new Map(rows().map((x) => [x.key, chatMark(x.host.name, x.session)]))
    const a = attention(marks.current, next, view === 'chats' && !away ? cur?.key : undefined, frame()) // a popup over the chat still shows it
    marks.current = next
    retitle(a.title)
    if (a.ring && bell.current && Date.now() - rang.current >= 3000)
      ((rang.current = Date.now()), process.stdout.write('\x07'))
    if (a.working && !spin.current)
      spin.current = onTick(() => retitle(attention(undefined, marks.current!, undefined, frame()).title))
    else if (!a.working && spin.current) (spin.current(), (spin.current = undefined))
  })
  useEffect(() => () => spin.current?.(), [])
  // The transcript's scroll state, read every 500 ms while the chat works or sits scrolled up; else only after a
  // scroll (keys, wheel, the edge), which calls look, or a resize.
  const [up, setUp] = useState(false)
  const look = useRef(() => {}),
    lastTop = useRef(-1)
  const working = cur?.session.status === 'working'
  useEffect(() => void (lastTop.current = -1), [shownChat])
  useEffect(() => {
    if (!shownChat) return void (look.current = () => {})
    look.current = () => {
      const last = lastTop.current
      const top = mainRef.current?.scrollTop ?? -1
      const b = mainRef.current,
        up = !!b && !atEnd(b)
      setUp(up)
      if (b) pinned(shownChat, !up) // only from a real read: a chat just opened may be put back scrolled up
      setFaded(top > 0)
      setPct(b ? scrollPct(b.scrollTop, b.scrollHeight, b.viewport.height) : undefined)
      if (b && !up) seen.current.set(shownChat, tailSeq.current)
      if (top === 0 && last !== 0 && !cleared.hidden && hasOlder(shownChat)) {
        // The page goes in above: the view keeps its place (once laid out), so the next page waits for the top again.
        const h = mainRef.current!.scrollHeight
        void loadOlder(shownChat).then(() => {
          let n = 0
          const keep = () => {
            const b = mainRef.current
            if (b && b.scrollHeight !== h) b.scrollTop = b.scrollHeight - h
            else if (b && n++ < 20) setTimeout(keep, 25)
          }
          keep()
        })
      }
      lastTop.current = top
    }
    // Not at once: a chat just opened is not laid out yet (its top would read as 0 and load older pages).
    const timer = working || up ? setInterval(() => look.current(), 500) : setTimeout(() => look.current(), 500)
    return () => clearInterval(timer) // a timeout too
  }, [shownChat, working, up, cols, lines, cleared.hidden]) // a resize moves the view too
  const scrolled = () => void setTimeout(() => look.current()) // after the scrollbox has moved
  // Each chat's transcript keeps its place this run (keys.ts anchorOf): saved as it goes (another chat, a panel),
  // put back once laid out, else it opens at the bottom. Scrolled up, the frame's line under it counts entries that came
  // in after the last one seen at the bottom.
  const readAt = useRef(new Map<Key, ReturnType<typeof anchorOf>>())
  const seen = useRef(new Map<Key, number>())
  const tailSeq = useRef(-1)
  tailSeq.current = nodes.at(-1)?.e.seq ?? -1
  useEffect(() => (shownChat ? () => pinned(shownChat, false) : undefined), [shownChat])
  const [faded, setFaded] = useState(false) // content hidden above: the top row fades under the border
  // Only the text fades, in each frame after drawing; the cells' backgrounds and the scrollbar stay.
  useEffect(() => {
    if (!faded || !shownChat) return
    const fade = (buf: OptimizedBuffer) => {
      const v = mainRef.current?.viewport
      if (!v?.width) return
      const m = new Float32Array(v.width * 3)
      for (let i = 0; i < v.width; i++) m.set([v.screenX + i, v.screenY, 1], i * 3)
      buf.colorMatrix(FADE, m, 1, TargetChannel.FG)
    }
    r.addPostProcessFn(fade)
    return () => r.removePostProcessFn(fade)
  }, [faded, shownChat])
  // The chat view's right border is the transcript's scrollbar: the thumb goes over it in each frame, so it moves
  // with every scroll; it never takes the border's colour, the accent while scrolled up. A click or drag on that border scrolls there.
  const [pct, setPct] = useState<number>()
  const frameRef = useRef<BoxRenderable>(null),
    lineRef = useRef(C.dim),
    edgeDrag = useRef(false)
  const framed = view === 'chats' && cur && !away ? cur.key : undefined
  useEffect(() => {
    if (!framed) return
    const draw = (buf: OptimizedBuffer) => {
      const f = frameRef.current,
        b = mainRef.current,
        v = b?.viewport
      const th = f && b && v && thumb(b.scrollTop, b.scrollHeight, v.height)
      if (!th) return
      const fg = RGBA.fromHex(atEnd(b) ? C.text : lineRef.current === C.accent ? C.bright : C.accent)
      for (let i = 0; i < th.size; i++) buf.drawText('┃', f.screenX + f.width - 1, v.screenY + th.at + i, fg)
    }
    r.addPostProcessFn(draw)
    return () => r.removePostProcessFn(draw)
  }, [framed])
  const onEdge = (e: MouseEvent) => {
    const f = frameRef.current,
      b = mainRef.current
    if (!f || !b) return
    if (e.type === 'down') edgeDrag.current = e.button === 0 && e.x === f.screenX + f.width - 1
    if (edgeDrag.current)
      ((b.scrollTop = edgeTop(e.y - b.viewport.screenY, b.scrollHeight, b.viewport.height)), scrolled())
  }
  const below =
    up && cur
      ? newBelow(
          nodes.map((n) => n.e.seq),
          seen.current.get(cur.key),
        )
      : 0
  const readKey = cur?.key
  const transcriptRef = useCallback(
    (b: ScrollBoxRenderable | null) => {
      mainRef.current = b
      const k = readKey,
        a = k ? readAt.current.get(k) : undefined
      if (!b || !k) return
      let n = 0
      const put = () => {
        if (!b.viewport.height) return void (n++ < 20 && setTimeout(put, 25))
        const top = restoreTop(a, entries(b), b.scrollHeight - b.viewport.height)
        if (top !== undefined) ((b.scrollTop = top), scrolled())
      }
      if (a) put()
      return () => {
        readAt.current.set(k, atEnd(b) ? undefined : anchorOf(entries(b), b.scrollTop))
        mainRef.current = null
        ;(setUp(false), setFaded(false), setPct(undefined))
      }
    },
    [readKey],
  )
  const toBottom = () => {
    const b = mainRef.current
    if (b) (b.scrollTo(b.scrollHeight), setUp(false), scrolled())
  }
  // A clean draft changed elsewhere, open in the composer: shown (onText then finds the draft unchanged, no op). cur, not
  // the selection: until the next render the mounted textarea is still this render's chat's.
  shared.hides = (k) => hist.current.k === k && hist.current.i >= 0
  shared.onDraft = (k, text) => {
    const ta = inputRef.current
    if (!ta || cur?.key !== k) return
    if (hist.current.k === k && hist.current.i >= 0) return void (hist.current.draft = text) // back from recall to it
    ta.setText(unbang(text))
    ta.gotoBufferEnd()
    setBang(isShell(text)) // only a "!" changed: setText of the same text fires no change
    setSlash(isShell(text) ? null : slashAt(text, text.length))
  }
  // Another chat: the composer takes that chat's draft and its height.
  useEffect(() => {
    const d = (cur && drafts.current.get(cur.key)) ?? ''
    setInRows(Math.min(COMPOSER_MAX, d.split('\n').length))
    setSlash(isShell(d) ? null : slashAt(d, d.length))
    setBang(isShell(d))
    setSlashShut(null)
    hist.current = { i: -1, draft: '', shown: '' }
  }, [cur?.key])
  // The composer mounts (another view, another chat, the first) with its draft and the cursor at 0: it goes after the text.
  const composing = !pop && focus === 'composer'
  useEffect(() => void (composing && inputRef.current?.gotoBufferEnd()), [composing, cur?.key])
  const [cmds, setCmds] = useState<SlashCommand[]>([])
  const [slashErr, setSlashErr] = useState('') // why the agent's list is missing
  const [slashIdx, setSlashIdx] = useState(0)
  const [slashShut, setSlashShut] = useState<string | null>(null) // the query esc closed it at
  // Plan limits of the chat's agent ("host/agent"), for the status bar: fetched on switching chats (hostd
  // caches 60 s), kept live by usage notifications.
  const [usage, setUsage] = useState<Record<string, AgentUsage>>({})
  const uKey = cur && `${cur.host.name}/${cur.session.agent}`
  useEffect(() => {
    if (!cur) return
    let live = true
    call(cur.host.name, 'agent.usage', { agent: cur.session.agent }).then(
      (u) => live && setUsage((m) => ({ ...m, [uKey!]: u })),
      () => {},
    )
    return () => void (live = false)
  }, [uKey])
  // H's popup: host.system, again every 5 s while open.
  const [sys, setSys] = useState<{ host: string; s?: HostSystem; err?: string } | null>(null)
  const [missing, setMissing] = useState<{ host: string; tools: string[]; st: Result<'host.status'> } | null>(null) // the host popup's install and update rows
  const [style, setStyle] = useState<{ host: string; v: Style } | null>(null) // the host popup's writing style row
  const sysHost = pop?.k === 'menu' && pop.kind === 'host' ? pop.host : undefined
  useEffect(() => {
    if (!sysHost) return void setSys(null)
    let on = true
    const load = () =>
      call(sysHost, 'host.system', {}).then(
        (s) => on && setSys({ host: sysHost, s }),
        (e) => on && setSys({ host: sysHost, err: msg(e) }),
      )
    void load()
    const id = setInterval(load, 5000)
    void call(sysHost, 'host.status', {}).then(
      (st) =>
        on
        && setMissing({
          host: sysHost,
          st,
          tools: Object.keys(st.tools).filter(
            (x) => !st.tools[x as keyof typeof st.tools] || (x === 'opencode' && isV1(st.tools.opencode?.version)),
          ),
        }),
      () => {},
    )
    void loadUpdates(client, sysHost)
    void call(sysHost, 'settings.get', {}).then(
      (v) => on && setStyle({ host: sysHost, v: v.host.style ?? 'askrubberduck' }),
      () => {},
    )
    return () => ((on = false), clearInterval(id))
  }, [sysHost])
  useEffect(
    () => client.on((u) => void (u.type === 'usage' && setUsage((m) => ({ ...m, [`${u.host}/${u.agent}`]: u.usage })))),
    [],
  )
  const w = at?.w
  // The open chat's workspace's running run scripts: re-listed as hostd's count of them changes.
  const [runScripts, setRunScripts] = useState<{ for: string; list: ScriptState[] }>()
  const runKey = cur && at && w?.running && cur.session.workspace.id === w.id ? `${at.h.name}/${w.id}/${w.running}` : ''
  useEffect(() => {
    if (!runKey) return
    void call(at!.h.name, 'script.list', { workspace: w!.id }).then(
      (x) => setRunScripts({ for: runKey, list: x.run.filter((s) => s.running) }),
      () => {},
    )
  }, [runKey])
  const runNames = runScripts?.for === runKey && runKey ? runScripts.list : []
  // What runs in the open chat: the strip above its composer; ↓ (an empty composer) or a click opens /tasks, at that line.
  const runLines = cur ? runningOf(cur.session, evs ?? [], runNames, Date.now()) : []
  const details = cur ? detailsOf(cur.session, runLines) : []
  const openRun = (x?: RunLine) =>
    setPop({ k: 'tasks', idx: Math.max(0, x ? details.findIndex((d) => d.id === detailId(x)) : 0) })
  // The tasks popup's selected task output, polled every 2 s while it shows.
  const detail = pop?.k === 'tasks' ? details[pop.idx] : undefined,
    task = detail?.task,
    runScript = detail?.line?.script
  const taskKey = task && cur ? `${cur.host.name}/${cur.session.id}/${task.id}` : ''
  const [taskOut, setTaskOut] = useState<{ for: string; text: string }>()
  useEffect(() => {
    if (!taskKey || !cur || !task) return
    const host = cur.host.name,
      session = cur.session.id,
      id = task.id
    const load = () =>
      call(host, 'session.taskOutput', { session, task: id }).then(
        (r) => setTaskOut({ for: taskKey, text: r.text }),
        () => {},
      )
    void load()
    const timer = setInterval(load, 2000)
    return () => clearInterval(timer)
  }, [taskKey])
  // Its prompt answers it only while the main view shows the chat it waits in, not under the workspaces panel (a: add project).
  const asking = !!pending && ((view === 'chats' && focus !== 'ws') || !at)
  // Chats waiting for approval, less the one whose prompt is on screen: the approval line over the status line.
  const questing = !!quest && ((view === 'chats' && focus !== 'ws') || !at) // its question, the same way
  const waiting = rows().filter(
    (x) => x.session.status === 'needs-approval' && !((asking || questing) && x.key === cur?.key),
  )
  // !: the approval on the notice line, in full: its line, and one with what the question leaves out.
  const apRow = pop?.k === 'approve' ? rows().find((x) => x.key === pop.key) : undefined
  const apReq = apRow && pendingApproval(apRow.key)
  const apMore = apReq ? askDetail(apReq.tool, apReq.input) : ''
  const lift = apReq ? (apMore ? 2 : 1) : waiting.length ? 1 : 0 // the approval line's rows
  // The approval prompt, in the composer's place while the chat asks: its request and chat, the last key or paste it
  // took (an answer needs CONFIRM_DELAY of quiet before it: typing meant for the composer is not one), whether ↑↓
  // moved in it (enter answers only then: a stray enter does not), answered yet, and the highlighted answer (a ref
  // too: keys in one burst run before the next render).
  const promptId = asking ? pending.id : ''
  const prompt = useRef({ id: '', key: '', at: 0, moved: false, done: false })
  const pickRef = useRef(0)
  if (prompt.current.id !== promptId)
    ((prompt.current = { id: promptId, key: cur?.key ?? '', at: Date.now(), moved: false, done: false }),
      (pickRef.current = 0))
  const [pick, setPick] = useState(0)
  useEffect(() => setPick(0), [promptId])
  // The question prompt, one question at a time: i its index, the answers so far, the highlight, what multi toggled,
  // other: this one's answer is typed ("Other…", typed: it so far) in a field of its own, never the composer, whose
  // draft is stored and shared and must not hold a secret; moved, at and done as the approval's. Rendered from the
  // ref (keys in one burst), set re-renders.
  const qId = questing ? quest.id : ''
  const qRef = useRef({
    id: '',
    key: '',
    i: 0,
    answers: [] as string[][],
    pick: 0,
    sel: [] as number[],
    other: false,
    typed: '',
    moved: false,
    at: 0,
    done: false,
  })
  if (qRef.current.id !== qId || (!!qId && qRef.current.key !== cur?.key))
    // one question's id may recur in another chat
    qRef.current = {
      id: qId,
      key: cur?.key ?? '',
      i: 0,
      answers: [],
      pick: 0,
      sel: [],
      other: false,
      typed: '',
      moved: false,
      at: Date.now(),
      done: false,
    }
  const [, setQTick] = useState(0)
  const setQ = (o: Partial<typeof qRef.current>) => (Object.assign(qRef.current, o), setQTick((n) => n + 1))

  // workspace.status (ahead/behind, dirty, chat costs) of the selected workspace, for the changes title (also
  // collapsed) and the workspace view; again with each diff load.
  const statusKey = w ? `${at.h.name}/${w.id}` : ''
  const [wsStatus, setWsStatus] = useState<{ for: string; st: WorkspaceStatus } | null>(null)
  useEffect(() => {
    if (!statusKey || !at || !w) return
    let live = true
    const timer = setTimeout(
      () =>
        call(at.h.name, 'workspace.status', { id: w.id }).then(
          (st) => live && setWsStatus({ for: statusKey, st }),
          () => {},
        ),
      LOAD_DELAY,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [statusKey, diff])
  const st = wsStatus?.for === statusKey ? wsStatus.st : null
  // f P U: workspace.git fetch, pull, push on the selected workspace; gitBusy: the one running, for the workspace view.
  const [gitBusy, setGitBusy] = useState<{ for: string; op: 'fetch' | 'pull' | 'push' } | null>(null)
  // Changes: the workspace's branch diff against a base (b steps through the app's diffBases; one no longer offered
  // falls back to the workspace's own), or what is not committed, one commit, or the selected chat's turn N ([ ]).
  const bases = w ? (({ pr, stack }) => diffBases(pr, stack))(wsStack(at.h, w, st)) : []
  const defPick = w ? defaultPick(wsStack(at.h, w, st).pr) : '' // a merged PR's own changes, else the branch
  const [base, setBase] = useState<string>()
  useEffect(() => setBase(undefined), [statusKey])
  const diffBase = bases.some((b) => b.value === base) ? base : undefined
  const vs =
    diffPick === '' && diffBase !== undefined
      ? ` · ${t('diff.vs')}${bases.find((b) => b.value === diffBase)!.label}`
      : ''
  // Loaded while the changes tab shows (then its tab shows the file count), not on every workspace picked.
  const diffKey = w
    ? `${at.h.name}/${w.id}/${diffPick.startsWith('t:') ? (cur ? `${cur.session.id}#${diffPick}` : '') : diffPick}/${diffBase ?? ''}`
    : ''
  useEffect(() => setFilePath(undefined), [diffKey])
  const diffShown = view === 'changes'
  useEffect(() => {
    if (!diffKey || !diffShown || !at || !w) return
    let live = true
    // Debounced: arrowing through rows loads only the one it stops on.
    const timer = setTimeout(
      () =>
        run(
          call(at.h.name, 'workspace.diff', {
            id: w.id,
            ...(diffPick ? diffParams(diffPick, cur?.session.id) : diffBase !== undefined && { base: diffBase }),
          }).then(({ patch, stat, commits }) => {
            if (live) (setDiff({ for: diffKey, files: changedFiles(patch, stat) }), setCommits(commits))
          }),
        ),
      LOAD_DELAY,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [diffKey, diffTick, diffShown])
  useEffect(
    () => (diffKey && at && w ? watchEdits(client, at.h.name, w.id, () => setDiffTick((n) => n + 1)) : undefined),
    [diffKey],
  )
  useEffect(() => void (setDiffPick((p) => (p.startsWith('t:') ? defPick : p)), (mode.current.escAt = 0)), [cur?.key])
  useEffect(() => void setDiffPick(defPick), [statusKey, defPick])
  useEffect(() => setCommits([]), [statusKey])
  const files = diff?.for === diffKey ? diff.files : null
  const order = files ? fileOrder(files, asTree) : []
  const picked = files?.findIndex((f) => f.path === filePath) ?? -1
  const fileIdx = picked >= 0 ? picked : (order[0] ?? 0)
  const file = files?.[fileIdx]
  // The diff follows the file picked in the list: its header to the top.
  useEffect(() => {
    if (view !== 'changes') return
    const timer = setTimeout(() => {
      const b = mainRef.current,
        c = b?.content.getChildren().find((x) => x.id === `cf-${file?.path}`)
      if (b && c) b.scrollTo(c.y - b.content.y)
    })
    return () => clearTimeout(timer)
  }, [file?.path, view, !diff])
  const fold = folded.for === diffKey ? folded.paths : new Set<string>()
  const toggleFold = (path: string) =>
    setFolded((x) => {
      const paths = new Set(x.for === diffKey ? x.paths : [])
      if (!paths.delete(path)) paths.add(path)
      return { for: diffKey, paths }
    })
  // PRs of every git project on a connected host, for the badges: now, every 60 s (not while away), and on picking a workspace.
  const gitProjects = state.hosts.flatMap((h) =>
    h.connected ? h.projects.filter((p) => p.git).map((p) => [h.name, p.id] as const) : [],
  )
  useEffect(() => {
    if (away) return
    const load = () => gitProjects.forEach(([h, p]) => void loadPrs(client, h, p))
    load()
    const timer = setInterval(load, 60_000)
    return () => clearInterval(timer)
  }, [gitProjects.join(), away])
  useEffect(() => void (w && at.p.git && at.h.connected && loadPrs(client, at.h.name, at.p.id)), [statusKey])

  // Scripts of the selected workspace (its tab shows whether one failed). An untrusted project file etc. lists nothing;
  // the error shows instead.
  const scriptsKey = w ? `${at.h.name}/${w.id}` : ''
  const loadScripts = (host: string, ws: string) =>
    call(host, 'script.list', { workspace: ws }).then(
      (x) => setScripts({ for: `${host}/${ws}`, list: x.run, err: '' }),
      (e) => setScripts({ for: `${host}/${ws}`, list: [], err: msg(e) }),
    )
  const list = scripts?.for === scriptsKey ? scripts.list : null
  const scriptName = scriptIdx ? list?.[scriptIdx - 1]?.name : 'setup'
  const listRef = useRef(list)
  listRef.current = list
  // Live script output; the log fetched on selecting a script replaces what streamed in before it.
  useEffect(() => {
    setLogs({})
    setScriptIdx(0)
    if (!scriptsKey || !at || !w) return
    const host = at.h.name,
      ws = w.id
    const off = client.on((u) => {
      if ((u.type !== 'script' && u.type !== 'scriptExit') || u.host !== host || u.workspace !== ws) return
      if (u.type === 'scriptExit') return void loadScripts(host, ws)
      setLogs((l) => ({ ...l, [u.name]: tail((l[u.name] ?? '') + u.chunk.replace(ANSI, '')) }))
      // Started elsewhere (web app, another TUI): re-list so it shows as running and can be stopped.
      const l = listRef.current
      if (l && u.name !== 'setup' && u.name !== 'teardown' && !l.some((x) => x.name === u.name && x.running))
        void loadScripts(host, ws)
    })
    return off
  }, [scriptsKey])
  // The list: loaded while the scripts tab shows, not on every workspace picked.
  const scriptsShown = view === 'scripts'
  useEffect(() => {
    if (!scriptsKey || !scriptsShown || !at || !w) return
    const host = at.h.name,
      ws = w.id,
      timer = setTimeout(() => void loadScripts(host, ws), LOAD_DELAY)
    return () => clearTimeout(timer)
  }, [scriptsKey, scriptsShown])
  // A script picked in /tasks: its log, once the list has it (after the reset above).
  const [wantScript, setWantScript] = useState<string>()
  useEffect(() => {
    const i = list?.findIndex((s) => s.name === wantScript) ?? -1
    if (i >= 0) (setScriptIdx(i + 1), setWantScript(undefined))
  }, [list, wantScript])
  useEffect(() => {
    if (!scriptsKey || !scriptName || view !== 'scripts' || !at || !w) return
    let live = true
    const timer = setTimeout(
      () =>
        call(at.h.name, 'script.log', { workspace: w.id, name: scriptName }).then(
          (x) => live && setLogs((l) => ({ ...l, [scriptName]: tail(x.text.replace(ANSI, '')) })),
          () => {},
        ),
      LOAD_DELAY,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [scriptsKey, scriptName, view])

  // Trust: for the popup, or the main view on a project row.
  const trustKey =
    pop?.k === 'menu' && pop.kind === 'trust'
      ? `${pop.host}/${pop.project}`
      : view === 'ws' && at && !w
        ? `${at.h.name}/${at.p.id}`
        : ''
  const loadTrust = (host: string, project: string) =>
    call(host, 'settings.get', { project }).then((v) => setTrust({ for: `${host}/${project}`, v }))
  useEffect(() => {
    if (!trustKey) return
    const i = trustKey.lastIndexOf('/')
    void run(loadTrust(trustKey.slice(0, i), trustKey.slice(i + 1)))
  }, [trustKey])
  const trustV = trust?.for === trustKey ? trust.v : null
  const findProject = (host: string, id: string) =>
    state.hosts.find((h) => h.name === host)?.projects.find((p) => p.id === id)
  // The project went away (removed, host disconnected): close its popup.
  useEffect(() => {
    const m = pop?.k === 'menu' ? pop : undefined
    if (
      (m?.kind === 'trust' && !findProject(m.host!, m.project!))
      || ((m?.kind === 'usage' || m?.kind === 'todos' || m?.kind === 'turns' || pop?.k === 'tasks') && !cur)
    )
      setPop(null)
    // Answered elsewhere (the app, another TUI, the chat's prompt): the next one waiting.
    if (pop?.k === 'approve' && pendingApproval(pop.key)?.id !== pop.id) approveAt(pendList()[0])
  })

  async function suspended(fn: () => Promise<unknown>) {
    setAway(true)
    ;(spin.current?.(), (spin.current = undefined)) // before the effect sees away: no frame into the child's terminal
    watchdogAway(true)
    await r.suspend() // its teardown clears the title: then the one from before the TUI, kept for the next exit
    process.stdout.write(`${POP_TITLE}${PUSH_TITLE}`)
    try {
      await fn()
    } finally {
      await r.resume()
      watchdogAway(false)
      setAway(false)
    }
  }

  async function native() {
    if (!cur) return
    const {
      host: { name: host },
      session: s,
    } = cur
    const rel = await call(host, 'session.release', { session: s.id })
    // Reclaim only once the native tmux session is gone; a detach keeps it released (/native reattaches).
    let gone = true
    try {
      if (!rel.agentSessionId) throw new Error(t('err.noAgentSession'))
      const cmd = nativeCmd(s.agent, rel.agentSessionId, rel.exe)
      const name = `dd-${s.id}-native`
      await suspended(async () => {
        await client.interactive(host, ['tmux', 'new', '-A', '-s', name, '-c', rel.dir, ...cmd])
        gone = (await client.interactive(host, ['tmux', 'has-session', '-t', name])) === 1
      })
    } finally {
      if (gone) await call(host, 'session.reclaim', { session: s.id })
      else notify(t('tui.nativeDetached', { id: s.id }))
    }
  }

  // A login row in the host popup (the agents, GitHub; codex's device code, remote), as the app's login tab: in this
  // terminal, relayed (hostlogin.ts). The terminal is the login's while it runs, so it asks how its page opens first
  // (unless the prefs say); through the host only for a remote one.
  // host.status then says whether it took (retried: the CLI may write its credentials late).
  async function login(host: string, kind: LoginKind, device = false) {
    const [st, hs] = await Promise.all([
      call(host, 'host.status', {}).catch(() => null),
      kind === 'gh' ? null : call(host, 'settings.get', {}).catch(() => null),
    ])
    const cmd = loginArgv(kind, hs?.host, st?.tools[kind]?.path, device),
      m = readOpenLinks(),
      remote = host !== 'local',
      h = remote && !!findBrowser()
    const via =
      (how: 'h' | 'b' | 'c'): LoginAsk =>
      (u, viaHost) =>
        void linkWays(u, () => viaHost().catch((e) => notify(`✕ ${(e as Error)?.message ?? e}`)))[how]?.()
    if (m !== 'ask') return loggedIn(host, kind, cmd, via(m === 'host' && remote ? 'h' : 'b'))
    const go = (how: 'h' | 'b' | 'c') => () => run(loggedIn(host, kind, cmd, via(how)))
    setPop({
      k: 'choose',
      at: Date.now(),
      text: t('tui.loginAsk', { agent: loginName(kind), host }),
      hint: t(h ? 'tui.openKeys' : 'tui.openKeysLocal', { host }),
      opts: { ...(h && { h: go('h') }), b: go('b'), c: go('c') },
    })
  }
  async function loggedIn(host: string, kind: LoginKind, argv: string[], relay?: LoginAsk) {
    const agent = loginName(kind)
    let code = -1
    await suspended(async () => void (code = await client.interactive(host, argv, relay)))
    const r = await loginDone(client, host, kind, code)
    notify(r === 'ok' ? t('login.ok', { agent, host }) : `✕ ${t(`login.${r}`, { agent, host, code })}`)
  }

  // A row in the host popup per missing tool, and per newer version (up: the way it was installed): its install or
  // update in this terminal (sudo prompts work); then hostd re-reads its login PATH and says whether the tool is there.
  async function install(host: string, tool: Installable, up?: { via?: ToolStatus['via'] }) {
    const argv = up ? updateCmd(tool, up.via) : installCmd(tool),
      k = up ? 'update' : 'install'
    if (!argv) return
    let code = -1
    await suspended(async () => void (code = await client.interactive(host, argv)))
    const r = await installDone(client, host, tool, code, !!up)
    notify(r === 'ok' ? t(`${k}.ok`, { tool, host }) : `✕ ${t(`${k}.${r}`, { tool, host, code })}`)
    if (up) await loadUpdates(client, host, true)
  }

  const connectedHosts = () => state.hosts.filter((h) => h.connected).map((h) => h.name)
  function wsChoices(host: string) {
    const h = state.hosts.find((x) => x.name === host)
    return (h?.workspaces ?? []).map((w) => ({
      id: w.id,
      projectId: w.projectId,
      label: `${h!.projects.find((p) => p.id === w.projectId)?.name ?? '?'}/${w.name}`,
    }))
  }

  // Loadout: the prefs file shared with the app (client/prefs.ts); seeded once from the hosts' model settings.
  const [slots, setSlots] = useState(() => readLoadout(PREFS, (e) => queueMicrotask(() => logActivity(e)))) // not mid-render
  // Factory's lab turned off elsewhere (the app, another TUI): its popup, and any it opened, close.
  const inFactory = (p?: Pop | null): boolean => !!p && ((p.k === 'menu' && p.kind === 'factory') || inFactory(p.up))
  useEffect(
    () =>
      watchLoadout(() => {
        setSlots(readLoadout(PREFS, logActivity))
        bell.current = readBell()
        if (!readLabs().includes('factory') && inFactory(popRef.current)) setPop(null)
      }),
    [],
  )
  const online = connectedHosts().join()
  useEffect(() => {
    if (slots || !canSeed(state.hosts)) return
    let live = true
    void Promise.all(
      connectedHosts().map((h) =>
        call(h, 'settings.get', {}).then(
          (v) => ({ name: h, settings: v.host }),
          () => null,
        ),
      ),
    ).then((r) => {
      if (!live) return
      const l = seedLoadout(r.filter((x) => x !== null))
      const had = readLoadout(PREFS, () => {}) // the app may have seeded it meanwhile
      if (!had) writeLoadout(l)
      setSlots(had ?? l)
    })
    return () => void (live = false)
  }, [online, !slots])
  // What m edits: the new-chat form's loadout (back), else the selected chat's.
  function modelTarget(back?: FormPop): { host: string; project?: string; slot: Slot } | undefined {
    if (back) {
      const v = back.values
      const agent = v.agent as AgentKind
      return {
        host: v.host ?? '',
        project: wsChoices(v.host ?? '').find((c) => c.label === v.workspace)?.projectId,
        slot: { agent, model: v.model ?? '', ...(v.effort && { effort: v.effort }), ...(v.fast && { fast: true }) },
      }
    }
    if (!cur) return
    const s = cur.session
    return {
      host: cur.host.name,
      project: s.workspace.projectId,
      slot: {
        agent: s.agent,
        model: s.model ?? '',
        ...(s.effort && { effort: s.effort }),
        ...(s.fast && { fast: true }),
      },
    }
  }
  const slotLabel = (host: string, s: Slot, project?: string) => modelLabel(s, listing(call, host, s.agent, project))
  // A pick: into the form; for a chat, its own agent's in place (session.configure), another agent's in a new
  // chat (session.handoff) after a y.
  function setModel(s: Slot, back: FormPop | undefined, keep: boolean) {
    if (back) {
      // another agent: its options start at the defaults
      const kept =
        s.agent === back.values.agent
          ? back.values
          : Object.fromEntries(Object.entries(back.values).filter(([k]) => !k.startsWith('opt:')))
      const f = {
        ...back,
        values: { ...kept, agent: s.agent, model: s.model, effort: s.effort ?? '', fast: s.fast ? '1' : '' },
      }
      const m = popRef.current
      return setPop(keep && m?.k === 'menu' ? { ...m, back: f } : f)
    }
    const r = cur
    if (!r) return
    const how = switchBy(r.session.agent, r.session.status, s)
    if (how === 'busy') return notify(`✕ ${t('handoff.busy')}`)
    if (how === 'configure')
      return void run(
        call(r.host.name, 'session.configure', {
          session: r.session.id,
          model: s.model || null,
          effort: s.effort || null,
          fast: s.fast || null,
        }),
      )
    const host = r.host.name
    // a slot's fast is dropped where the listing says the model has none (hostd would refuse it), as in the app
    // (kept while the listing is still loading)
    const known = listings.get(`${host}/${s.agent}/${r.session.workspace.projectId}`)?.models
    const fast = s.fast && (known ? !!known.find((x) => x.id === s.model)?.fast : true)
    setPop({
      k: 'choose',
      at: Date.now(),
      text: `${t('handoff.title', { target: `${s.agent} · ${slotLabel(host, s, r.session.workspace.projectId)}` })}? ${t('handoff.note')}`,
      opts: {
        y: () =>
          call(host, 'session.handoff', {
            session: r.session.id,
            agent: s.agent,
            ...(s.model && { model: s.model }),
            ...(s.effort && { effort: s.effort }),
            ...(fast && { fast: true }),
          }).then((n) => pickChat(key(host, n.id))),
      },
    })
  }
  // The menu over the form stays open on the form with the option set.
  function setOptionInForm(back: FormPop, id: string, v: string) {
    const m = popRef.current
    const f = { ...back, values: { ...back.values, [`opt:${id}`]: v } }
    setPop(m?.k === 'menu' ? { ...m, back: f } : f)
  }
  // The models menu: effort and fast of the current model, then the loadout (★), then every agent's listing
  // (a chat's own agent first; another agent's continues in a new chat).
  function modelItems(back?: FormPop): Item[] {
    const tg = modelTarget(back)
    if (!tg) return []
    const { host, project, slot } = tg
    const info = listing(call, host, slot.agent, project).find((m) => (slot.model ? m.id === slot.model : m.isDefault))
    const pick = (s: Slot, keep = false) => ({ run: () => setModel(s, back, keep), keep })
    const now = { ...slot, model: slot.model || info?.id || '' } // "default" resolved, so its row gets the ✓
    const fixed = back ? undefined : slot.agent
    const row = (s: Slot, star: boolean): Item => ({
      left: `${star ? '★' : ' '} ${s.agent} · ${slotLabel(host, s, project)}`,
      right: [same(s, now) && '✓', fixed && s.agent !== fixed && `→ ${t('tui.newChatRow')}`].filter(Boolean).join(' '),
      ...pick(s),
    })
    return [
      ...(info?.efforts.length || slot.effort
        ? [
            {
              left: `${t('models.effort')}: ${slot.effort || t('common.default')}`,
              right: '↻',
              ...pick({ ...slot, effort: nextEffort(info?.efforts ?? [], slot.effort ?? '') || undefined }, true),
            },
          ]
        : []),
      ...(info?.fast
        ? [
            {
              left: `${t('models.fast')}: ${slot.fast ? t('tui.on') : t('tui.off')}`,
              right: '↻',
              ...pick({ ...slot, fast: !slot.fast || undefined }, true),
            },
          ]
        : []),
      ...(!back && cur && PLAN_AGENTS.includes(slot.agent)
        ? [
            {
              left: `${t('chat.plan')}: ${cur.session.plan ? t('tui.on') : t('tui.off')}`,
              right: '↻',
              keep: true,
              run: () => run(call(host, 'session.configure', { session: cur.session.id, plan: !cur.session.plan })),
            },
          ]
        : []),
      // the agent's own options, cycled like effort; "" is its default. The form's go to its opt:<id> values.
      ...(back || cur
        ? listingOptions(call, host, slot.agent, project).map((o): Item => {
            const v = (back ? back.values[`opt:${o.id}`] : cur!.session.options?.[o.id]) ?? ''
            const next = nextEffort(
              o.values.map((x) => x.id),
              v,
            )
            return {
              left: `${optionName(o)}: ${o.values.find((x) => x.id === v)?.name ?? (v || (o.default ? t('models.defaultIs', { name: o.default }) : t('common.default')))}`,
              right: '↻',
              keep: true,
              run: () =>
                back
                  ? setOptionInForm(back, o.id, next)
                  : run(
                      call(host, 'session.configure', { session: cur!.session.id, options: { [o.id]: next || null } }),
                    ),
            }
          })
        : []),
      ...(slots ?? []).map((s) => row(s, true)),
      ...(fixed ? [fixed, ...AGENTS.filter((a) => a !== fixed)] : AGENTS).flatMap((a) =>
        listing(call, host, a, project).map((m) =>
          row({ agent: a, model: m.id, ...(m.defaultEffort && { effort: m.defaultEffort }) }, false),
        ),
      ),
    ]
  }

  // Add project: fs.list of the typed path's directory on the popup's host.
  const add = pop?.k === 'menu' && pop.kind === 'add' ? pop : null
  const dirsKey = add ? `${add.host}\0${pathParts(add.q).dir}` : ''
  const [dirs, setDirs] = useState<{ for: string; r?: Result<'fs.list'>; err?: string } | null>(null)
  useEffect(() => {
    if (!dirsKey) return
    const [host, dir] = dirsKey.split('\0') as [string, string]
    let live = true
    call(host, 'fs.list', { path: dir }).then(
      (r) => live && setDirs({ for: dirsKey, r }),
      (e) => live && setDirs({ for: dirsKey, err: msg(e) }),
    )
    return () => void (live = false)
  }, [dirsKey])
  function dirItems(m: Extract<Pop, { k: 'menu' }>): Item[] {
    const { dir, tail } = pathParts(m.q)
    const d = dirs?.for === `${m.host}\0${dir}` ? dirs : null
    if (d?.err) return [{ left: d.err, right: '', fg: C.err }]
    // A file manager: enter opens a folder, tab adds it; the first rows add this folder and go up.
    const go = (q: string) => setPop({ ...m, q, idx: 0, sel: undefined })
    const r = d?.r,
      up = r && parentDir(r.path, r.home)
    const here: Item[] =
      r && !tail
        ? [
            {
              left: t('tui.addHere', { path: dir }),
              right: r.git ? t('tui.git') : '',
              run: () => addProject({ ...m, q: dir }),
              add: () => addProject({ ...m, q: dir }),
            },
            ...(up ? [{ left: '../', right: '', run: () => go(up), keep: true }] : []),
          ]
        : []
    return [
      ...here,
      ...(r?.dirs ?? [])
        .filter((x) => shownDir(tail, x) && fuzzy(tail.toLowerCase(), x.name.toLowerCase()))
        .map((x) => ({
          left: `${x.name}/`,
          right: x.git ? t('tui.git') : '',
          run: () => go(`${dir}${x.name}/`),
          keep: true,
          add: () => addProject({ ...m, q: `${dir}${x.name}/` }),
        })),
    ]
  }
  // The loaded listing of the menu's directory, if any.
  const listed = (m: Extract<Pop, { k: 'menu' }>) =>
    dirs?.for === `${m.host}\0${pathParts(m.q).dir}` ? dirs.r : undefined
  function addProject(m: Extract<Pop, { k: 'menu' }>) {
    const { dir, tail } = pathParts(m.q)
    const host = m.host!
    const path = (tail ? m.q : dir).replace(/(.)\/$/, '$1')
    setPop(null)
    void run(call(host, 'project.add', { path }).then((p) => (setWsPick(`p:${host}/${p.id}`), focusOn('ws'))))
  }
  const defaultWs = (host: string) =>
    wsChoices(host).find((c) => at?.h.name === host && c.id === w?.id)?.label ?? wsChoices(host)[0]?.label ?? NEW()

  // The new-chat form with its first message focused: the slash menu works there.
  function formPrompt(m: Pop | null): boolean {
    return m?.k === 'form' && m.kind === 'new' && formFields(m)[m.focus]?.key === 'prompt'
  }
  function formFields(m: FormPop): Field[] {
    const host = { key: 'host', label: t('common.host'), choices: connectedHosts() }
    const agent = { key: 'agent', label: t('common.agent'), choices: [...AGENTS] }
    const permission = {
      key: 'permission',
      label: t('common.permission'),
      choices: [t('common.default'), t('perm.bypass'), t('perm.ask')],
    } // default: omitted, hostd decides
    const plan = PLAN_AGENTS.includes(m.values.agent as AgentKind)
      ? [{ key: 'plan', label: t('chat.plan'), choices: [t('common.default'), t('tui.on'), t('tui.off')] }]
      : [] // as permission
    if (m.kind === 'import') return [host, agent, { key: 'id', label: t('common.sessionId') }, permission]
    const fresh =
      m.values.workspace === NEW()
        ? [
            { key: 'path', label: t('common.path') },
            { key: 'mode', label: t('common.mode'), choices: [t('modal.worktree'), t('modal.folderMode')] },
            { key: 'branch', label: t('common.branch') },
            { key: 'pr', label: t('tui.prField') },
          ]
        : []
    const tg = modelTarget(m)!
    const model = {
      key: 'model',
      label: t('models.model'),
      shown: `${tg.slot.agent} · ${slotLabel(tg.host, tg.slot, tg.project)}`,
    }
    // The first message: multi-line, with the composer's keys and slash menu.
    const prompt = {
      key: 'prompt',
      label: t('common.prompt'),
      rows: formRows,
      node: (focused: boolean) => (
        <textarea
          ref={formRef}
          focused={focused}
          initialValue={m.values.prompt ?? ''}
          flexGrow={1}
          wrapMode="char"
          keyBindings={COMPOSER_KEYS}
          onContentChange={formText}
          onCursorChange={reslash}
          onSubmit={() => {
            const f = popRef.current
            if (f?.k === 'form') void run(submitForm(f, { ...f.values, prompt: formRef.current?.plainText ?? '' }))
          }}
          placeholder={focused ? t('tui.formPromptHint') : ''}
          placeholderColor={C.dim}
          textColor={C.text}
          focusedTextColor={C.text}
        />
      ),
    }
    const skip = m.ws ? [{ key: 'skip', label: t('tui.noChat'), shown: t('tui.noChatHint') }] : []
    return [
      host,
      {
        key: 'workspace',
        label: t('common.workspace'),
        choices: [...wsChoices(m.values.host ?? '').map((c) => c.label), NEW()],
      },
      ...fresh,
      agent,
      model,
      permission,
      ...plan,
      prompt,
      ...skip,
    ]
  }
  function formText() {
    const ta = formRef.current
    if (!ta) return
    setPop((m) => (m?.k === 'form' ? { ...m, values: { ...m.values, prompt: ta.plainText } } : m))
    setFormRows(textRows(ta))
    reslash()
  }

  // made: a workspace just created (n), preselected; the form can leave it without a chat.
  function openForm(kind: 'new' | 'import', made?: { host: string; id: string }, prompt?: string) {
    const hosts = connectedHosts()
    const host = made?.host ?? (at && hosts.includes(at.h.name) ? at.h.name : (hosts[0] ?? ''))
    const ws = made ? (wsChoices(host).find((c) => c.id === made.id)?.label ?? defaultWs(host)) : defaultWs(host)
    const values = {
      host,
      workspace: ws,
      agent: cur?.session.agent ?? 'claude',
      mode: t('modal.worktree'),
      permission: t('common.default'),
      plan: t('common.default'),
      path: w?.repoPath ?? at?.p.path ?? '',
      ...(prompt && { prompt }),
    }
    setFormRows(1)
    const m: FormPop = { k: 'form', kind, values, focus: 0, ...(made && { ws: wsId(made.host, made.id) }) }
    setPop({ ...m, focus: formFields(m).findIndex((f) => !f.choices && f.shown === undefined) })
  }

  // The same menu serves the new-chat form's first message: the commands a new chat of its agent would have
  // (agent.commands, as no session exists yet) and none of duckdock's own (they act on a chat).
  const formSlash = formPrompt(pop) ? (pop as FormPop) : undefined
  const formProject =
    formSlash && wsChoices(formSlash.values.host ?? '').find((c) => c.label === formSlash.values.workspace)?.projectId
  const slashSrc = formSlash ? `${formSlash.values.host}\0${formSlash.values.agent}\0${formProject ?? ''}` : cur?.key
  const slashing = (!!formSlash || !!cur) && slashQ !== null
  // Asked on each opening: claude's list changes as skills are found.
  useEffect(() => {
    if (!slashing || !slashSrc) return
    let live = true
    const k = slashSrc
    setCmds(slashCache.get(k) ?? [])
    setSlashErr('')
    const asked = formSlash
      ? call(formSlash.values.host!, 'agent.commands', {
          agent: formSlash.values.agent as AgentKind,
          ...(formProject && { project: formProject }),
        }).then((r) => (r.error ? Promise.reject(new Error(r.error)) : r.commands))
      : call(cur!.host.name, 'session.commands', { session: cur!.session.id }).then((r) => r.commands)
    asked.then(
      (cs) => (slashCache.set(k, cs), live && setCmds(cs)),
      (e) => live && setSlashErr(msg(e).slice(0, 80)),
    )
    return () => void (live = false)
  }, [slashSrc, slashing])
  useEffect(() => setSlashIdx(0), [slashQ])
  // Into or out of the form's message: the query is that field's, or the composer's again.
  useEffect(() => (setSlashShut(null), reslash()), [!!formSlash])
  const desc = (id: string) => ((b) => t(b.desc ?? b.label))(KEYS.find((b) => b.id === id)!)
  // /labs only once typed whole; /factory and /devices only with their lab on.
  const offLab = (id: string) =>
    ((id === 'factory' || id === 'devices') && !readLabs().includes(id === 'devices' ? 'remote' : 'factory'))
    || (id === 'views' && !viewsOn())
  const unlisted = (id: string, q: string) => (id === 'labs' && !labsTyped(q)) || offLab(id)
  const own = (q: string) =>
    Object.entries(SLASH)
      .filter(([, id]) => !unlisted(id, q))
      .map(([name, id]) => ({ name, description: desc(id) }))
  const slashOf = (q: string | null, mid: boolean) =>
    (q !== null
      && (!!formSlash || !!cur)
      && (formSlash || (!pop && focus === 'composer' && !asking && !questing))
      && slashShut !== q
      && slashMatches([...(mid || formSlash ? [] : [...builtins(), ...own(q)]), ...cmds], `/${q}`))
    || []
  const slashList = slashOf(slashQ, slashMid)
  // The command menu (the composer's and the new-chat form's), w columns wide: a rule with the pick's place, then a
  // window of max rows around the pick; the names in a column, the typed part and the pick in accent, `›` marking it.
  const slashRows = (max: number, w: number) => {
    const from = windowStart(slashIdx, slashList.length, max),
      shown = slashList.slice(from, from + max)
    const pick = Math.min(slashIdx, slashList.length - 1),
      q = slashQ ?? '',
      pos = ` ${pick + 1}/${slashList.length}`
    const head = (c: SlashCommand) => `/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ''}`
    const nameW = Math.min(Math.max(...shown.map((c) => width(head(c)))), Math.floor(w / 2))
    return (
      <>
        <text
          height={1}
          flexShrink={0}
          wrapMode="none"
          fg={C.dim}
        >
          {'─'.repeat(Math.max(0, w - width(pos)))}
          {pos}
        </text>
        {shown.map((c, i) => {
          const on = from + i === pick,
            typed = c.name.toLowerCase().startsWith(q.toLowerCase()) ? q.length : 0
          const hint = c.argumentHint ? ` ${c.argumentHint}` : '',
            pad = ' '.repeat(Math.max(0, nameW - width(head(c))))
          return (
            <Click
              key={c.name}
              click={() => (setSlashIdx(from + i), press('tab'))}
            >
              <text
                height={1}
                flexShrink={0}
                wrapMode="none"
                bg={on ? C.selBg : undefined}
              >
                <span fg={C.accent}>{on ? '› ' : '  '}</span>
                <span fg={C.accent}>/{c.name.slice(0, typed)}</span>
                <span fg={on ? C.accent : C.text}>{c.name.slice(typed)}</span>
                <span fg={C.dim}>
                  {hint}
                  {pad}
                  {'  '}
                  {cut(c.description, w - 2 - nameW - 2)}
                </span>
              </text>
            </Click>
          )
        })}
        {slashErr && (
          <text
            height={1}
            flexShrink={0}
            wrapMode="none"
            fg={C.warn}
          >
            {'  '}
            {cut(t('chat.slashUnavailable', { error: slashErr }), w - 2)}
          </text>
        )}
      </>
    )
  }
  async function submitForm(m: FormPop, values: Record<string, string>) {
    const v = (k: string) => values[k]?.trim() ?? ''
    const agent = v('agent') as AgentKind
    const perm = (['bypass', 'ask'] as const).find((x) => t(`perm.${x}`) === v('permission')),
      permission = perm ? { permission: perm } : {}
    // The first message as typed (its spaces and blank lines are the user's); only an empty one is left out.
    // the agent options picked in the models menu, kept as opt:<id> values
    const options = Object.fromEntries(
      Object.entries(values).flatMap(([k, x]) => (k.startsWith('opt:') && x ? [[k.slice(4), x]] : [])),
    )
    const opts = {
      ...(v('prompt') && { prompt: values.prompt! }),
      ...(v('model') && { model: v('model') }),
      ...(v('effort') && { effort: v('effort') }),
      ...(v('fast') && { fast: true }),
      ...(Object.keys(options).length && { options }),
      ...(PLAN_AGENTS.includes(agent)
        && v('plan') !== t('common.default')
        && v('plan') && { plan: v('plan') === t('tui.on') }),
    }
    let s
    if (m.kind === 'import') {
      if (!v('id')) throw new Error(t('tui.idRequired'))
      s = await call(v('host'), 'session.import', { agent, ...permission, agentSessionId: v('id') })
    } else if (v('workspace') === NEW()) {
      if (!v('path')) throw new Error(t('tui.pathRequired'))
      const pr = v('pr').replace(/^#/, '')
      if (pr && !/^[1-9]\d*$/.test(pr)) throw new Error(t('tui.prNumber'))
      s = await newChat(client, v('host'), {
        agent,
        ...permission,
        path: v('path'),
        mode: v('mode') === t('modal.folderMode') ? 'folder' : 'worktree',
        ...(v('branch') && { branch: v('branch') }),
        ...(pr && { pr: Number(pr) }),
        ...opts,
      })
    } else {
      const ws = wsChoices(v('host')).find((c) => c.label === v('workspace'))
      if (!ws) throw new Error(t('tui.pickWs'))
      s = await call(v('host'), 'session.create', { workspace: ws.id, agent, ...permission, ...opts })
    }
    setPop(null)
    setFilter(null)
    setWsPick(wsId(v('host'), s.workspace.id))
    select(key(v('host'), s.id))
    focusOn('composer')
  }

  function focusOn(f: Focus) {
    mode.current.escAt = 0
    setFocus(f)
    if (f !== 'main' && f !== 'composer') setSide(f)
    if (f === 'composer') setSide('chats')
    if (f === 'composer' || f === 'changes' || f === 'scripts') setMainTab(f === 'composer' ? 'chats' : f)
  }
  // Chats in the scope of a workspaces row; picking a row reopens its chat (keys.ts reopen).
  function pickWs(id: string | undefined) {
    if (!id) return
    setWsPick(id)
    const xs = chatsOf(id)
    const k = reopen(
      xs.map((x) => x.k),
      lastChat.current.get(id),
      (k) => {
        const x = xs.find((y) => y.k === k)!
        return chatMark(x.h.name, x.s)
      },
    )
    if (k) select(k)
  }
  function pickChat(k: Key | undefined) {
    if (!k) return
    select(k)
    const x = selectedRow()
    if (x) setWsPick(wsId(x.host.name, x.session.workspace.id))
  }
  useLastOpen(
    lastStore,
    at?.w ? { host: at.h.name, ws: at.w.id, ...(cur && { chat: cur.session.id }) } : null,
    (host, ws, chat) => (chat ? pickChat(chat) : setWsPick(wsId(host, ws))),
  )
  const scrollMain = (d: number) => (mainRef.current?.scrollBy(d), scrolled())
  // A chat tab (the tab bar, ← → with nothing typed, alt+1-9 from anywhere): that chat in the chat view, its composer
  // focused unless the workspaces panel has focus.
  function tabTo(k: Key | undefined) {
    if (!k) return
    pickChat(k)
    setMainTab('chats')
    if (focusRef.current !== 'composer' && focusRef.current !== 'ws') focusOn('composer')
  }
  const tabStep = (d: number) => {
    if (focusRef.current === 'ws' && !at?.w) return false // a project row's chats are its workspaces'
    const i =
        focusRef.current === 'changes' || focusRef.current === 'scripts' ? -1 : chats.indexOf(selectedRow()?.key ?? ''),
      n = chats.length
    tabTo(chats[i < 0 ? (d > 0 ? 0 : n - 1) : (i + d + n) % n])
  }
  const step = <T,>(arr: T[], cur: T | undefined, d: number) =>
    arr[Math.max(0, Math.min(arr.length - 1, (cur === undefined ? -1 : arr.indexOf(cur)) + d))]
  // From live state (refs, the store): several keys in one stdin chunk run before the next render.
  function move(d: number) {
    const focus = focusRef.current
    const pick = wsPickRef.current
    if (focus === 'ws') pickWs(step(wsIds, pick && wsIds.includes(pick) ? pick : wsCur, d))
    else if (focus === 'changes') {
      const at = Math.max(0, order.indexOf(files?.findIndex((f) => f.path === filePathRef.current) ?? -1))
      setFilePath(files?.[order[Math.max(0, Math.min(order.length - 1, at + d))]!]?.path)
    } else if (focus === 'scripts') setScriptIdx((i) => Math.max(0, Math.min(list?.length ?? 0, i + d)))
    else scrollMain(d)
  }
  // What "always" grants, in words: hostd's (approval_request.always), else the tool.
  const scopeOf = (p: { tool: string; always?: string }) => p.always ?? t('tui.alwaysTool', { tool: toolLabel(p.tool) })
  // "Always" asks first with its scope named, as the app's (ap.alwaysConfirm): y grants it, any other key goes back.
  const askAlways = (scope: string, act: () => Promise<unknown>, up?: Pop) =>
    setPop({
      k: 'choose',
      text: t('ap.alwaysConfirm', { scope }),
      opts: { y: act },
      at: Date.now(),
      ...(up && { up }),
    })
  // Only a deliberate key answers: y a n (N: never, where hostd names always's scope) or 1 2 3 4 (always then
  // confirms, askAlways; a plan's 3 hands off, then c or w), or enter after ↑↓. Other typing, a held (repeat) key and
  // a bare enter are dropped. false: not the prompt's key (esc, tab, ctrl keys go on as anywhere). ponytail: a
  // terminal that sends no repeat flag cannot mark a held y; the quiet wait covers it.
  const ANSWERS: ApprovalDecision[] = ['allow', 'always', 'deny', 'never']
  const answerKeys = (p?: { always?: string }) => (p?.always ? 'yanN' : 'yan')
  function promptKey(id: string, c: string, repeat: boolean): boolean {
    const p = prompt.current,
      plain = thePlan === undefined,
      keys = plain ? answerKeys(pending) : 'yn',
      n = Math.max(3, keys.length)
    if (id === 'up' || id === 'down')
      return ((p.moved = true), setPick((pickRef.current = (pickRef.current + (id === 'up' ? n - 1 : 1)) % n)), true)
    if (!c && id !== 'return') return false
    const now = Date.now(),
      quiet = now - p.at >= CONFIRM_DELAY
    p.at = now // every key it takes restarts the wait, so slow typing ("data") never answers
    const i = repeat
      ? -1
      : c
        ? Math.max(keys.indexOf(latin(c)), '1234'.slice(0, n).indexOf(c))
        : p.moved
          ? pickRef.current
          : -1
    if (i < 0 || !quiet || p.done) return true
    // This render's chat and request may be stale within a burst (the finder opened another chat, esc left): live state.
    const r = selectedRow()
    if (focusRef.current !== 'composer' || popRef.current || r?.key !== p.key || pendingApproval(r.key)?.id !== p.id)
      return true
    const plan = planOf(pendingApproval(r.key))
    if (plan !== undefined) {
      // A failed hand-off leaves the approval waiting: the prompt answers again.
      const act = (a: PlanAct) => (
        (p.done = true),
        run(
          answerPlan(call, r.host.name, r.session, p.id, plan, a, '').then(
            (s) => s && pickChat(key(r.host.name, s.id)),
            (e) => ((p.done = false), Promise.reject(e)),
          ),
        )
      )
      if (i < 2) return (act(i ? 'deny' : 'approve'), true)
      return (
        setPop({
          k: 'choose',
          at: Date.now(),
          text: t('tui.handoffAsk'),
          hint: t('tui.handoffKeys'),
          opts: { c: () => act('toChat'), w: () => act('toWorkspace') },
        }),
        true
      )
    }
    const go = () => (
      (p.done = true),
      call(r.host.name, 'session.approve', { session: r.session.id, id: p.id, decision: ANSWERS[i]! })
    )
    if (ANSWERS[i] === 'always') askAlways(scopeOf(pendingApproval(r.key)!), go)
    else void run(go()) // the prompt stays until hostd resolves it (done): a second key does nothing
    return true
  }
  // The question prompt's keys: ↑↓ move, space toggles (multi), enter after ↑↓ (or space) picks and goes on, the last
  // one sending them all; a digit is its row's ↑↓ and enter at once (a toggle when multi); esc declines (not an
  // interrupt). As the approval's, only CONFIRM_DELAY after the last key.
  function questionKey(id: string, c: string, repeat: boolean): boolean {
    const q = qRef.current,
      qq = quest!.questions[q.i]!,
      n = qq.options.length + (qq.custom ? 1 : 0)
    if (id === 'up' || id === 'down')
      return (setQ({ moved: true, pick: (q.pick + (id === 'up' ? n - 1 : 1)) % n }), true)
    if (!c && id !== 'return' && id !== 'escape') return false
    const now = Date.now(),
      quiet = now - q.at >= CONFIRM_DELAY
    if (c !== ' ' && !(qq.multi && /^[1-9]$/.test(c))) q.at = now // a toggle needs the wait but restarts none: enter right after it confirms
    if (repeat || !quiet || q.done) return true
    if (id === 'escape') return (answerQ(null), true)
    const toggle = (j: number) =>
      setQ({ moved: true, pick: j, sel: q.sel.includes(j) ? q.sel.filter((x) => x !== j) : [...q.sel, j] })
    if (c === ' ' && qq.multi && q.pick < qq.options.length) return (toggle(q.pick), true)
    const d = /^[1-9]$/.test(c) && +c <= n ? +c - 1 : -1
    if (d >= 0 && qq.multi && d < qq.options.length) return (toggle(d), true)
    if (d < 0 && (id !== 'return' || !q.moved)) return true
    const pick = d < 0 ? q.pick : d
    if (pick === qq.options.length) return (setQ({ other: true, typed: '', pick }), focusOn('composer'), true)
    if (qq.multi && !q.sel.length) return true // nothing ticked: no answer yet
    nextQ(qq.multi ? ticked(qq, q.sel) : [qq.options[pick]!.label])
    return true
  }
  const ticked = (qq: Question, sel: number[]) => qq.options.filter((_, j) => sel.includes(j)).map((o) => o.label)
  // "Other…"'s enter: the typed answer (a multi one keeps its ticks); again before it is through, nothing.
  function otherAnswer() {
    const q = qRef.current,
      qq = quest?.questions[q.i],
      value = q.typed.trim()
    if (!qq || !q.other || !value || q.done) return
    nextQ(qq.multi ? [...ticked(qq, q.sel), value] : [value])
  }
  function nextQ(a: string[]) {
    const q = qRef.current,
      answers = [...q.answers, a]
    if (answers.length < quest!.questions.length)
      return void setQ({
        answers,
        i: q.i + 1,
        pick: 0,
        sel: [],
        other: false,
        typed: '',
        moved: false,
        at: Date.now(),
      })
    answerQ(answers)
  }
  function answerQ(answers: string[][] | null) {
    // Live state, as the approval's: the burst may have left the chat.
    const q = qRef.current,
      r = selectedRow()
    if (focusRef.current !== 'composer' || popRef.current || r?.key !== q.key || pendingQuestion(r.key)?.id !== q.id)
      return
    q.done = true
    void run(
      call(r.host.name, 'session.answer', { session: r.session.id, id: q.id, answers }).catch(
        (e) => ((q.done = false), Promise.reject(e)),
      ),
    )
  }
  // !: the approvals waiting anywhere, round from the selected chat (store.ts waitingAfter), less those answered here
  // (hostd's resolve is on its way).
  const answered = useRef(new Set<string>())
  const pendList = () =>
    waitingAfter(state.selected).flatMap((x) => {
      const p = pendingApproval(x.key)
      return p && !answered.current.has(p.id) ? [{ key: x.key, p }] : []
    })
  const approveAt = (y?: { key: Key; p: { id: string } }) =>
    setPop(y ? { k: 'approve', key: y.key, id: y.p.id, at: Date.now() } : null)
  // The notice line's keys, as the prompt's (y a n, 1 2 3: a deliberate one, CONFIRM_DELAY after it showed); then the
  // next one waiting, or back where the focus was. enter opens the chat, ! the next one, esc leaves.
  function approveKey(pop: Extract<Pop, { k: 'approve' }>, id: string, k: KeyEvent, c: string) {
    const l = pendList(),
      i = l.findIndex((y) => y.p.id === pop.id)
    if (id === 'escape') return setPop(null)
    if (id === '!' || id === 'meta+!') return l.length > 1 && approveAt(l[(i + 1) % l.length])
    if (id === 'return') return (setPop(null), pickChat(pop.key), focusOn('composer'))
    const now = Date.now(),
      quiet = now - pop.at >= CONFIRM_DELAY
    if (c) pop.at = now // every key restarts the wait, as the prompt's: a held y (no repeat flag) never reaches the next one
    const r = rows().find((x) => x.key === pop.key)
    const p = r && pendingApproval(r.key),
      keys = answerKeys(p)
    const n =
      c && !k.repeated && k.eventType !== 'repeat'
        ? Math.max(keys.indexOf(latin(c)), '1234'.slice(0, keys.length).indexOf(c))
        : -1
    if (n < 0 || !quiet || !r || !p || p.id !== pop.id) return
    const ap = pop.id
    const go = () => (
      answered.current.add(ap),
      call(r.host.name, 'session.approve', { session: r.session.id, id: ap, decision: ANSWERS[n]! }).catch(
        (e) => (answered.current.delete(ap), Promise.reject(e)),
      )
    )
    if (ANSWERS[n] === 'always') return askAlways(scopeOf(p), () => go().then(() => approveAt(pendList()[0])), pop)
    void run(go())
    approveAt(l.filter((y) => y.p.id !== ap)[0])
  }
  // The workspaces panel, or the main view showing its row; or a / command, which acts on the open chat's workspace.
  const viaSlash = useRef(false)
  function slashRun(name: string) {
    if (offLab(SLASH[name]!)) return
    viaSlash.current = true
    try {
      ACT[SLASH[name]!]!()
    } finally {
      viaSlash.current = false
    }
  }
  const onWs = () => viaSlash.current || focusRef.current === 'ws' || (focusRef.current === 'main' && view === 'ws')
  // A worktree asks archive (a) or remove (r) first; remove then wants its y.
  function removeWs() {
    if (!at || !onWs()) return false
    if (!w) {
      const p = at.p,
        host = at.h.name,
        n = at.h.workspaces.filter((x) => x.projectId === p.id).length
      const text = removeProjectText(p.name, n)
      return setPop({
        k: 'choose',
        text,
        opts: { y: () => call(host, 'project.remove', { id: p.id, force: true }).then(() => setWsPick(null)) },
        at: Date.now(),
      })
    }
    const n = at.h.sessions.filter((s) => s.workspace.id === w.id).length
    const text = removeWsText(w, n)
    const host = at.h.name
    // A busy workspace (an agent mid-turn, a task or shell) is refused without force: a second confirm says what
    // force does, then retries with it. ponytail: matches the refusal by "busy" in its message; a code if hostd grows one.
    const orForce = (go: (force: boolean) => Promise<unknown>, ask: string) =>
      go(false).catch((e) => {
        if (!/busy/i.test(msg(e))) throw e
        setPop({ k: 'choose', text: ask, opts: { y: () => go(true) }, at: Date.now() })
      })
    const remove = () =>
      setPop({
        k: 'choose',
        text,
        at: Date.now(),
        opts: {
          y: () =>
            orForce(
              (force) =>
                call(host, 'workspace.remove', { id: w.id, ...(force && { force }) }).then(() => setWsPick(null)),
              t('tui.removeBusy', { name: wsLabel(w) }),
            ),
        },
      })
    if (w.mode !== 'worktree' || w.archivedAt) return remove()
    setPop({
      k: 'choose',
      text: t('tui.archiveOrRemove', { name: wsLabel(w) }),
      hint: t('tui.archiveKeys'),
      at: Date.now(),
      opts: {
        a: () =>
          run(
            orForce(
              (force) =>
                call(host, 'workspace.archive', { id: w.id, ...(force && { force }) }).then(() =>
                  notify(t('toast.archived', { name: wsLabel(w) })),
                ),
              t('confirm.archiveBusy', { name: wsLabel(w) }),
            ),
          ),
        r: remove,
      },
    })
  }
  // r on an archived worktree: workspace.restore after a y, as the app's Restore; a refusal (branch gone) is the notice.
  function restoreWs() {
    if (!at || !w || !onWs() || !w.archivedAt || w.mode !== 'worktree') return false
    const host = at.h.name,
      ws = w
    setPop({
      k: 'choose',
      at: Date.now(),
      text: t('tui.restoreWs', { name: wsLabel(ws), branch: ws.branch ?? '?' }),
      opts: {
        y: () =>
          call(host, 'workspace.restore', { id: ws.id }).then(() => notify(t('toast.restored', { name: wsLabel(ws) }))),
      },
    })
  }
  // R: restart the selected row's host, as the app's restart link: an outdated one, or this build put there again.
  function restartHostd() {
    const h = at?.h
    if (!h?.connected) return false
    const text = restartText(h) + (h.outdated === 'client' ? '' : t('tui.restartHostdApp'))
    setPop({ k: 'choose', at: Date.now(), text, opts: { y: () => call(h.name, 'host.shutdown', { force: true }) } })
  }
  // m (/move): the worktree to another connected host (move.ts in this process), picked by number. Only into the one project
  // there with the same origin; diverged branches and the rest are the app's.
  function moveWs() {
    if (!at || !w || !onWs() || w.mode !== 'worktree' || w.archivedAt) return false
    const host = at.h.name,
      ws = w
    const others = state.hosts.filter((h) => h.connected && h.name !== host).slice(0, 9)
    if (!others.length) return void notify(t('tui.moveNoHost'))
    const go = (to: string) =>
      run(
        (async () => {
          const origin = (await call(host, 'workspace.status', { id: ws.id })).origin
          const ps = origin ? await call(to, 'project.match', { origin }) : []
          if (ps.length !== 1) return notify(`✕ ${t('tui.moveNoProject', { origin: origin ?? '?', host: to })}`)
          const r = await moveWorkspace(call, host, to, { workspace: ws.id, project: ps[0]!.id }, (l) => notify(l))
          if (!('diverged' in r)) shared.rekey(key(host, ws.id), key(to, r.workspace.id)) // its pin or group in the app
          notify(
            'diverged' in r
              ? `✕ ${t('move.diverged', { branch: r.diverged, host: to })}`
              : [
                  t('move.done', { name: wsLabel(ws), host: to }),
                  ...(r.envDropped.length ? [t('move.envDropped', { names: r.envDropped.join(', ') })] : []),
                ].join(' · '),
          )
        })(),
      )
    setPop({
      k: 'choose',
      at: Date.now(),
      text: t('tui.moveTo', { name: wsLabel(ws), hosts: others.map((h, i) => `${i + 1} ${h.name}`).join('  ') }),
      hint: t('tui.moveKeys'),
      opts: Object.fromEntries(others.map((h, i) => [String(i + 1), () => go(h.name)])),
    })
  }
  function gitOp(op: 'fetch' | 'pull' | 'push') {
    if (!at || !w || !onWs() || w.archivedAt) return false
    if (gitBusy)
      return void notify(
        t(`git.${gitBusy.op === 'fetch' ? 'fetching' : gitBusy.op === 'pull' ? 'pulling' : 'pushing'}`),
      )
    if (op === 'push' && st?.sync?.ahead && st.sync.behind) return void notify(`✕ ${t('git.pullFirst')}`)
    const host = at.h.name,
      ws = w,
      k = `${host}/${ws.id}`
    setGitBusy({ for: k, op })
    void run(
      call(host, 'workspace.git', { id: ws.id, op })
        .then((st) => (setWsStatus({ for: k, st }), setDiffTick((n) => n + 1)))
        .finally(() => setGitBusy(null)),
    )
  }
  // [ ]: the PR below or above in the stack, checked out here after a y (force, with a checkpoint, when dirty).
  // One that another workspace has opens that workspace instead.
  function stackStep(d: number) {
    if (!at || !w || !onWs()) return false
    const { pr, stack } = wsStack(at.h, w, st)
    if (!pr || !stack) return void notify(t('tui.notStacked'))
    const to = stack[stack.indexOf(pr) + d]
    if (!to) return void notify(t('tui.stackEnd'))
    const host = at.h.name,
      ws = w
    const other = at.h.workspaces.find(
      (x) => x.id !== ws.id && x.projectId === ws.projectId && !x.archivedAt && prOf([to], x.branch, x.createdAt),
    )
    if (other) return pickWs(wsId(host, other.id))
    void run(
      call(host, 'workspace.status', { id: ws.id }).then((s) =>
        setPop({
          k: 'choose',
          at: Date.now(),
          text:
            t('tui.switchPr', { n: to.number, branch: to.crossRepo ? `pr/${to.number}` : to.head, name: wsLabel(ws) })
            + (s.dirty ? t('tui.switchDirty') : ''),
          opts: {
            y: () =>
              call(host, 'workspace.switch', { id: ws.id, pr: to.number, ...(s.dirty && { force: true }) }).then(
                (r) => {
                  if (r.existing) return pickWs(wsId(host, r.id))
                  return call(host, 'workspace.status', { id: ws.id }).then((st) =>
                    setWsStatus({ for: `${host}/${ws.id}`, st }),
                  )
                },
              ),
          },
        }),
      ),
    )
  }
  function turnStep(d: number) {
    if (!w) return false
    // Cycle: a merged PR's own changes, branch, uncommitted, the branch's commits (newest first), turn 1..N of the chat (N = last finished turn).
    const last = cur && state.events.get(cur.key)?.findLast((e) => e.type === 'turn_end')
    const opts = [
      ...(defPick ? [defPick] : []),
      '',
      'u',
      ...commits.map((c) => `c:${c.sha}`),
      ...Array.from({ length: last?.type === 'turn_end' ? last.turn : 0 }, (_, i) => `t:${i + 1}`),
    ]
    setDiffPick(opts[(opts.indexOf(diffPick) + d + opts.length) % opts.length]!)
  }
  function baseStep() {
    if (!bases.length) return void notify(t('tui.noBases'))
    setDiffPick('')
    setBase(bases[(bases.findIndex((b) => b.value === diffBase) + 1) % bases.length]!.value)
  }
  // c: the PR's checks (pr.view), in a menu.
  const [prView, setPrView] = useState<{ for: string; n: number; v?: Result<'pr.view'>; err?: string } | null>(null)
  function openChecks() {
    if (!at || !w || !onWs()) return false
    const { pr } = wsStack(at.h, w, st)
    if (!pr) return void notify(t('pr.none', { branch: st?.branch ?? w.branch ?? '' }))
    const f = `${at.h.name}/${w.projectId}#${pr.number}`
    const got = (x: { v?: Result<'pr.view'>; err?: string }) => setPrView((p) => (p?.for === f ? { ...p, ...x } : p))
    setPrView({ for: f, n: pr.number })
    setPop({ k: 'menu', kind: 'checks', q: '', idx: 0 })
    call(at.h.name, 'pr.view', { project: w.projectId, number: pr.number }).then(
      (v) => got({ v }),
      (e) => got({ err: msg(e) }),
    )
  }
  const checkItems = (): Item[] => {
    const v = prView?.v,
      err = prView?.err || v?.error
    if (err || !v) return [{ left: err || '…', right: '', fg: err ? C.err : C.dim }]
    if (!v.checks.length) return [{ left: t('pr.noChecks'), right: '', fg: C.dim }]
    return v.checks.map((c) => ({
      left: c.name,
      glyph: [CHECK[c.state], C[CHECK_ROLE[c.state]]],
      right: c.state === 'skipped' ? t('pr.skipped') : duration(c),
      run: c.url ? () => openLink(c.url!) : undefined,
    }))
  }
  function script(restart: boolean) {
    const s = scriptIdx ? list?.[scriptIdx - 1] : w && { name: 'setup', running: w.setup?.state === 'running' }
    if (!s || !at || !w) return false
    const host = at.h.name,
      ws = w.id
    const m = s.running && !restart ? 'script.stop' : 'script.run'
    void run(call(host, m, { workspace: ws, name: s.name }).then(() => loadScripts(host, ws)))
  }
  // The trust popup's rows: the three modes (trusted and unsafe ask a y first), then approving the exact file.
  function trustItems(host: string, project: string): Item[] {
    const p = findProject(host, project)
    if (!p) return []
    const tr = trustV?.trust
    const setMode = (m: TrustMode) => () => call(host, 'project.setTrust', { project, mode: m })
    // Reload after: a refusal (file changed since shown) must show the current file, not the stale hash.
    const ask = (text: string, act: () => Promise<unknown>) =>
      setPop({ k: 'choose', text, at: Date.now(), opts: { y: () => act().finally(() => loadTrust(host, project)) } })
    const go: Record<TrustMode, () => unknown> = {
      trusted: () => p.trustMode !== 'trusted' && ask(t('confirm.trusted', { name: p.name }), setMode('trusted')),
      ask: () => run(setMode('ask')().then(() => loadTrust(host, project))),
      unsafe: () => p.trustMode !== 'unsafe' && ask(t('tui.setUnsafe', { name: p.name }), setMode('unsafe')),
    }
    const approve = () => {
      if (p.trustMode !== 'ask' || !tr?.hash || tr.state === 'trusted' || trustV?.error)
        return void notify(t('tui.nothingToApprove'))
      ask(t('tui.approveFile', { name: p.name, hash: tr.hash.slice(0, 12) }), () =>
        call(host, 'settings.trust', { project, hash: tr.hash! }),
      )
    }
    return [
      ...(['trusted', 'ask', 'unsafe'] as const).map((m) => ({
        left: t(`trust.mode.${m}`),
        right: m === p.trustMode ? '✓' : '',
        run: go[m],
      })),
      {
        left: t('tui.k.approve'),
        right: tr ? `${t(`settings.project.state.${tr.state}`)}${tr.hash ? ` · ${tr.hash.slice(0, 12)}` : ''}` : '',
        run: approve,
      },
    ]
  }
  // The help and host popups' first rows: this client's and the host's hostd's full versions.
  const verItems = (host?: string): Item[] => {
    const v = host && state.hosts.find((h) => h.name === host)?.version
    return [
      { left: `duckdock ${VERSION}`, right: '', fg: C.dim, keep: true },
      ...(host ? [{ left: `hostd ${v || '?'}`, right: host, fg: C.dim, keep: true }] : []),
    ]
  }
  // The host popup's rows: log in each agent and GitHub (codex by device code too, remote), install what is missing, update what is old,
  // then the machine's facts.
  function hostItems(host: string): Item[] {
    const facts: [string, string][] =
      sys?.host !== host ? [[t('common.loading'), '']] : sys.err ? [[sys.err, '']] : systemRows(sys.s!)
    const pad = Math.max(...facts.map(([k]) => width(k)))
    return [
      ...verItems(host),
      ...LOGINS.map((kind) => ({
        left: t('tui.loginRow', { agent: loginName(kind) }),
        right: '',
        run: () => run(login(host, kind)),
      })),
      ...(host !== 'local'
        ? [{ left: t('tui.deviceRow'), right: '', run: () => run(login(host, 'codex', true)) }]
        : []),
      ...(style?.host === host
        ? [
            {
              left: `${t('settings.style')}: ${t(`settings.style.${style.v}`)} · ${t(`settings.style.${style.v}Hint`)}`,
              right: '↻',
              keep: true,
              run: () => {
                const v = STYLES[(STYLES.indexOf(style.v) + 1) % STYLES.length]!
                void run(
                  call(host, 'settings.setHost', { patch: { style: v === 'askrubberduck' ? null : v } }).then(() =>
                    setStyle({ host, v }),
                  ),
                )
              },
            },
          ]
        : []),
      ...(missing?.host === host ? (missing.tools as Installable[]) : []).map((tool) => ({
        left: t('tui.installRow', { tool }),
        right: '',
        run: () => run(install(host, tool)),
      })),
      ...(missing?.host === host
        ? (Object.entries(state.updates.get(host)?.latest ?? {}) as [Installable, string][])
        : []
      )
        .filter(([tool]) => missing!.st.tools[tool])
        .map(([tool, version]) => ({
          left: t('tui.updateRow', { tool, version }),
          right: '',
          run: () => run(install(host, tool, { via: missing!.st.tools[tool]!.via })),
        })),
      ...facts.map(([k, v]) => ({
        left: `${k.padEnd(pad)}  ${v}`,
        right: '',
        fg: sys?.err ? C.err : C.dim,
        keep: true,
      })),
    ]
  }
  // The usage popup's rows: the chat's context and its agent's plan limits, then compact and refresh.
  function usageItems(): Item[] {
    if (!cur) return []
    const u = usage[uKey!],
      c = cur.session.context,
      pct = c ? ctxPct(c) : 0,
      now = Date.now()
    const lvl = (l: string) => (l === 'err' ? C.err : l === 'warn' ? C.warn : C.text)
    const L = (left: string, fg: string = C.text): Item => ({ left, right: '', fg, keep: true })
    const host = cur.host.name,
      sid = cur.session.id,
      k = uKey!,
      agent = cur.session.agent,
      status = cur.session.status
    return [
      L(
        `${t('ctx.title')}  ${c ? `${bar(pct, 10)} ${tokens(c.used)} / ${tokens(c.window)} (${pct}%)` : '—'}`,
        c ? lvl(ctxLevel(pct)) : C.text,
      ),
      L(
        `${!c ? t('ctx.none') : c.compactAt ? t('ctx.untilCompact', { n: tokens(Math.max(0, c.compactAt - c.used)) }) : t('ctx.left', { n: tokens(Math.max(0, c.window - c.used)) })} · ${t('ctx.age', { d: span(now - cur.session.createdAt) })}`,
        C.dim,
      ),
      L(`${t('ctx.limits')}${u?.account?.plan ? ` · ${u.account.plan}` : ''}`),
      ...(!u
        ? [L(t('common.loading'), C.dim)]
        : u.account?.kind === 'apiKey'
          ? [L(t('usage.perToken'), C.dim)]
          : [
              ...u.windows.map((x, _, ws) =>
                L(
                  `${windowLabel(x.label).padEnd(Math.max(...ws.map((y) => windowLabel(y.label).length)))} ${bar(x.usedPercent ?? 0, 10)} ${x.usedPercent === null ? '?' : `${x.usedPercent}%`}  ${x.resetsAt ? resetText(x.resetsAt, now) : ''}`,
                  lvl(windowLevel(x)),
                ),
              ),
              ...(u.credits ? [L(`${t('usage.credits')}  ${creditsText(u.credits)}`)] : []),
              ...(!u.windows.length && !u.credits ? [L(usageNote(u), C.dim)] : []),
              L(
                t('usage.updated', {
                  time: new Date(u.fetchedAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }),
                }) + (u.live ? ` · ${t('usage.live')}` : ''),
                C.dim,
              ),
            ]),
      {
        left: t('tui.compactRow'),
        right: '/compact',
        run: () =>
          midTurn(status)
            ? notify(`✕ ${t('ctx.busy')}`)
            : !c
              ? notify(`✕ ${t('ctx.none')}`)
              : setPop({
                  k: 'choose',
                  text: t('tui.compactAsk', { id: sid }),
                  opts: { y: () => call(host, 'session.compact', { session: sid }) },
                  at: Date.now(),
                }),
      },
      {
        left: t('tui.refreshRow'),
        right: '',
        keep: true,
        run: () =>
          run(call(host, 'agent.usage', { agent, refresh: true }).then((u) => setUsage((m) => ({ ...m, [k]: u })))),
      },
    ]
  }

  // /findings: the chat's review findings (its latest card); enter opens the changes at the file, /dismiss takes the id.
  const findingItems = (): Item[] => {
    const v = evs?.findLast((e) => e.type === 'review')
    const fs = v?.type === 'review' ? v.review.rounds.flatMap((r) => r.findings) : []
    return fs.length
      ? fs.map((f) => ({
          left: `${f.file}:${f.line} ${f.text}`,
          right: f.state === 'open' ? f.id : findingNote(f),
          fg: f.state === 'open' ? C.text : C.dim,
          run: () => (setFilePath(f.file), focusOn('changes')),
        }))
      : [{ left: t('review.none'), right: '', keep: true, fg: C.dim }]
  }

  // /todos: the chat's latest task list, done ones too.
  const todoItems = (): Item[] => {
    const xs = cur?.session.todos ?? []
    return xs.length
      ? xs.map((x) => ({
          left: x.text,
          right: '',
          keep: true,
          fg: TODO_FG[x.status][1],
          glyph: [TODO_GLYPH[x.status], TODO_FG[x.status][0]],
        }))
      : [{ left: t('todos.none'), right: '', keep: true, fg: C.dim }]
  }

  // Fork or reset: a picker of the open chat's finished turns (what is not rewound away), newest first.
  const turnsPick = (how: 'tab' | 'workspace' | 'reset' | 'review') =>
    !cur
      ? false
      : midTurn(cur.session.status) && how !== 'review'
        ? notify(`✕ ${t('handoff.busy')}`)
        : setPop({ k: 'menu', kind: 'turns', q: '', idx: 0, how })
  // A row per turn_end: its number and its user message's first line; acting at its seq as the app's ⋯ does. Reset
  // skips the latest: nothing after it to rewind.
  // workspace.review of the open chat (a reviewer's: the chat it reviews), at a turn; the card comes as its event.
  const review = (turn?: number) =>
    !!cur
    && (run(
      call(cur.host.name, 'workspace.review', {
        id: cur.session.workspace.id,
        session: cur.session.reviewOf ?? cur.session.id,
        ...(turn !== undefined && { turn }),
      }).then(() => notify(t('review.running'))),
    ),
    true)
  function turnItems(how: 'tab' | 'workspace' | 'reset' | 'review'): Item[] {
    if (!cur) return []
    const host = cur.host.name,
      session = cur.session.id,
      rows: Item[] = []
    let ask = ''
    for (const e of liveEvents(evs ?? [])) {
      if (e.type === 'user') ask = e.text.trim().split('\n', 1)[0] ?? ''
      if (e.type !== 'turn_end') continue
      const seq = e.seq
      const turn = e.turn
      rows.unshift({
        left: t('tui.turnRow', { n: e.turn, text: ask }),
        right: '',
        run: () =>
          how === 'review'
            ? void review(turn)
            : how === 'reset'
              ? setPop({
                  k: 'choose',
                  at: Date.now(),
                  text: t('fork.resetConfirm'),
                  opts: { y: () => call(host, 'session.rewind', { session, seq }) },
                })
              : run(
                  call(host, 'session.fork', { session, seq, ...(how === 'workspace' && { newWorkspace: true }) }).then(
                    (n) => pickChat(key(host, n.id)),
                  ),
                ),
      })
    }
    return how === 'reset' ? rows.slice(1) : rows
  }

  // hostd takes the chat's oldest waiting message: it may be older than the loaded events.
  const resolveMsg = (deliver: boolean) => {
    if (!cur || (!unsent.length && !hasOlder(cur.key))) return notify(`✕ ${t('msg.noneWaiting')}`)
    void run(call(cur.host.name, 'session.deliver', { session: cur.session.id, deliver }))
  }

  // /factory: every connected host's line (factory.list, again every 3 s while open), by project: its andon, then its
  // items. A waiting item asks the human: queue again or drop; a running one: stop; a proposed or deferred one (the gate;
  // its text an agent's, shown to read): go or kill; a delivered document: accept or reject (the document is read in
  // its chat, or the app); a queued one shows its ticket's text read only, with its link; any with a chat opens it. A
  // document kind shows after the $. Enqueueing goes through the readiness card: f on a ticket's page (toLine), the
  // app's, or `duckdock factory enqueue <project> <KEY>`. A builder's open question shows as
  // "asks <to>", its choice showing it as its chat does; one to the human is answered from its chat's prompt (o), in the
  // app or by `duckdock factory answer`. A builder's dispute of a
  // criterion: keep or drop it, in the running item's choice; a document a role accepted under role+report: seen.
  const [fac, setFac] = useState<Record<string, Result<'factory.list'>>>({})
  const facOpen = pop?.k === 'menu' && pop.kind === 'factory'
  useEffect(() => {
    if (!facOpen) return
    let live = true
    const one = (h: string) =>
      void call(h, 'factory.list', {}).then(
        (r) => live && (feed(h, r.items), setFac((m) => ({ ...m, [h]: r }))),
        () => {},
      )
    const load = () => connectedHosts().forEach(one)
    load()
    const timer = setInterval(load, FACTORY_FALLBACK_MS),
      off = client.on((u) => void (u.type === 'factory' && one(u.host)))
    return () => void ((live = false), clearInterval(timer), off())
  }, [facOpen])
  // The views lab: a build's end said (as the app's toast), from every list read; while one is under way as last seen
  // and /factory is closed, its project's line read again as it changes till it ends.
  useEffect(() => {
    if (!viewsOn()) return
    onViewEnd((_, item, v) => viewSaid(v.name, item.key, v))
    const read = (only?: { host: string; project: string }) =>
      facOpen
      || buildingIn().forEach(
        ({ host, project }) =>
          (!only || (only.host === host && only.project === project))
          && void call(host, 'factory.list', { project }).then(
            (r) => feed(host, r.items, project),
            () => {},
          ),
      )
    const timer = setInterval(read, FACTORY_FALLBACK_MS),
      off = client.on((u) => void (u.type === 'factory' && read(u)))
    return () => void (onViewEnd(null), clearInterval(timer), off())
  }, [facOpen, viewsOn()])
  // /labs: a row per lab; enter turns it on or off in the prefs file the app shares.
  function labsItems(): Item[] {
    const on = readLabs()
    return [
      { left: t('labs.note'), right: '', fg: C.dim, keep: true },
      ...LABS.map((id): Item => ({
        left: t(`labs.${id}`),
        right: t(on.includes(id) ? 'tui.on' : 'tui.off'),
        keep: true,
        run: () => (
          writeLinks({ labs: on.includes(id) ? on.filter((x) => x !== id) : [...on, id] }),
          setPop((m) => m && { ...m })
        ),
      })),
    ]
  }
  // /devices (the "remote" lab): remote access on or off (remote-cli.ts, as `duckdock remote enable|disable`), and why it
  // serves no phone while on; serve --remote's paired devices (devices.ts, as `duckdock remote`, wherever the panel runs:
  // panel.ts): pair one (a name, then its code and the address as text), and each device with its last seen; enter on
  // one asks to revoke it. Last, where the panel runs: this Mac or a connected host; enter on another asks, then moves it
  // there (what that one lacks listed, nothing moved).
  const refreshDevices = () =>
    remotePanel
      .status()
      .then(
        (s) => (setAccess(s), remotePanel.list()),
        (e) => (setAccess(msg(e)), null),
      )
      .then(
        (l) => l && setDevList(l),
        (e) => setDevList(msg(e)),
      )
  function devicesItems(): Item[] {
    if (typeof devList === 'string') return [{ left: devList, right: '', fg: C.err }] // remote.db unreadable: say so, not crash the render
    const list = devList ?? []
    const pair = (name: string) =>
      remotePanel.pair(name).then(
        ({ code, origin, login }) =>
          setPop({
            k: 'choose',
            at: Date.now(),
            title: t('devices.add'),
            hint: t('tui.devicesClose'),
            opts: {},
            text: [
              t('tui.pairCode', { code: `${code.slice(0, 4)}-${code.slice(4)}` }),
              origin ? t('tui.pairAt', { origin, login: login ?? '' }) : t('devices.noAddress'),
            ].join('\n'),
          }),
        (e) => setAccess(msg(e)),
      )
    const st = typeof access === 'object' ? access : null,
      at = st?.at ?? 'local'
    const toggle = () => void remotePanel.setOn(!st?.on).then(setAccess, (e) => setAccess(msg(e)))
    const where = deviceWhere
    const move = (to: string) => {
      setMoving({ to })
      void remotePanel
        .move(to, (line) => setMoving({ to, line }))
        .then(
          (r) => (r.missing.length ? setMoving({ to, missing: r.missing }) : (setMoving(null), void refreshDevices())),
          (e) => setMoving({ to, missing: [msg(e)] }),
        )
    }
    const head: Item[] = [
      { left: t('devices.access'), right: t(st?.on ? 'tui.on' : 'tui.off'), keep: true, run: toggle },
      ...(typeof access === 'string' ? [{ left: access, right: '', fg: C.err }] : []),
      ...(st
        ? [
            {
              left: accessText(st),
              right: '',
              fg: C.dim,
            },
          ]
        : []),
      ...(st?.on && st.why ? [{ left: t('devices.access.why', { why: st.why }), right: '', fg: C.err }] : []),
      ...(st?.on && st.login
        ? [
            { left: t('devices.access.login'), right: '', fg: C.warn },
            { left: `  ${st.login}`, right: '', fg: C.text },
          ]
        : []),
    ]
    const machines: Item[] = [
      { left: `── ${t('devices.where')} ──`, right: '', fg: C.dim },
      ...[...new Set(['local', ...connectedHosts().filter((h) => h !== 'local'), at])].map((h): Item => ({
        left: where(h),
        right: h === at ? '✓' : '',
        keep: true,
        run: () =>
          h !== at
          && !(moving && !moving.missing)
          && setPop((m) => ({
            k: 'choose',
            at: Date.now(),
            up: m ?? undefined,
            text: t('tui.whereQ', { host: where(h) }),
            opts: { y: () => (move(h), setPop({ k: 'menu', kind: 'devices', q: '', idx: 0 })) },
          })),
      })),
      ...(moving && !moving.missing
        ? [{ left: moving.line ?? t('devices.where.moving', { host: where(moving.to) }), right: '', fg: C.dim }]
        : []),
      ...(moving?.missing
        ? [
            { left: t('devices.where.missing', { host: where(moving.to) }), right: '', fg: C.err },
            ...moving.missing.map((x): Item => ({ left: `  ${x}`, right: '', fg: C.err })),
          ]
        : []),
    ]
    return [
      ...head,
      st?.on
        ? {
            left: `+ ${t('devices.add')}`,
            right: '',
            keep: true,
            run: () =>
              setPop((m) => ({
                k: 'rename',
                text: t('devices.name'),
                q: 'iPhone',
                up: m ?? undefined,
                save: async (v) => void (await pair(v)),
              })),
          }
        : { left: t('devices.access.pairOff'), right: '', fg: C.dim },
      ...(list.length
        ? list.map((d): Item => ({
            left: `${d.name}  ${d.login}${d.push ? `  ${t('devices.push')}` : ''}`,
            right: d.seen ? t('devices.seen', { ago: ago(Date.now() - d.seen) }) : t('devices.never'),
            keep: true,
            run: () =>
              setPop((m) => ({
                k: 'choose',
                at: Date.now(),
                up: m ?? undefined,
                text: t('devices.revokeQ', { name: d.name }),
                opts: {
                  y: () =>
                    void remotePanel
                      .revoke(d.id)
                      .then(refreshDevices, (e) => setAccess(msg(e)))
                      .then(() => setPop({ k: 'menu', kind: 'devices', q: '', idx: 0 })),
                },
              })),
          }))
        : [{ left: t('devices.none'), right: '', fg: C.dim }]),
      ...machines,
    ]
  }
  function factoryItems(): Item[] {
    const rows = Object.entries(fac)
      .filter(([h]) => connectedHosts().includes(h))
      .flatMap(([host, r]) => {
        const ids = [...new Set([...Object.keys(r.configured), ...r.items.map((i) => i.project), ...r.halted])]
        return ids.flatMap((id): Item[] => {
          const halted = r.halted.includes(id),
            paused = (r.paused ?? []).includes(id),
            name = findProject(host, id)?.name ?? id,
            a = r.admission?.[id]
          // The watch's admission: admitted k/n, else shadow (each decision the human's), and lost to a weekly run.
          const adm = !a
            ? ''
            : ` (${a.admitted ? t('factory.admitted', { agree: a.eval!.agree, n: a.eval!.n }) : `${t('factory.shadow')}${a.lost ? `, ${t('factory.lost')}` : ''}`})`
          const items = r.items.filter((i) => i.project === id),
            c = r.configured[id],
            hd = c && headOf(items, c),
            un = unownedOf(items)
          const reload = () => call(host, 'factory.list', {}).then((x) => setFac((m) => ({ ...m, [host]: x })))
          // Its watch and decide models (the app's pickers), a row of their own under its items (the project's row has no
          // room left): enter on it picks one, then the model; a local setting.
          const kn = (k: 'watch' | 'decide') => t(k === 'watch' ? 'factory.watchModel' : 'factory.decideModel')
          const spec = (k: 'watch' | 'decide') => c?.[k]?.model ?? t('factory.modelOff').toLowerCase()
          const models = `${kn('watch').toLowerCase()} ${spec('watch')}${adm} · ${kn('decide').toLowerCase()} ${spec('decide')}`
          const pickModel = (k: 'watch' | 'decide', typesafe?: string) => {
            const opts = decisionModels(slots ?? [], c?.[k]?.model, typesafe),
              keyOf = (v: string, n: number) => (v === '' ? 'o' : v === 'typesafe' ? 't' : String(n - 1))
            setPop({
              k: 'choose',
              at: Date.now(),
              text: `${name}: ${kn(k)} ${spec(k)}`,
              hint: opts.map((o, n) => `${keyOf(o.value, n)} ${o.label}`).join(' · '),
              opts: Object.fromEntries(
                opts.map((o, n) => [
                  keyOf(o.value, n),
                  () =>
                    run(
                      call(host, 'settings.setLocal', {
                        project: id,
                        patch: { factory: { [k]: { model: o.value || 'off' } } },
                      }).then(reload),
                    ),
                ]),
              ),
            })
          }
          const head: Item = {
            id: `${host}/${id}`,
            left: `── ${name} · ${host}${hd ? ` · ${hd.wip} · ${hd.week}` : ''}${un.n ? ` · ${t('factory.unowned', un)}` : ''}${halted ? ` · ${t('factory.halted')}` : ''}${paused ? ` · ${t('factory.paused')}` : ''} ──`,
            right: t(halted ? 'factory.resume' : 'factory.halt'),
            fg: halted ? C.warn : C.text,
            keep: true,
            run: () => run(call(host, 'factory.halt', { project: id, on: !halted }).then(reload)),
          }
          const decision: Item[] = c
            ? [
                {
                  id: `${host}/${id}/models`,
                  left: `  ${models}`,
                  right: '',
                  fg: C.dim,
                  keep: true,
                  run: () =>
                    run(
                      call(host, 'settings.get', {}).then((v) =>
                        setPop((m) => ({
                          k: 'choose',
                          at: Date.now(),
                          up: m ?? undefined,
                          text: `${name}: ${models}`,
                          hint: `w ${kn('watch')} · d ${kn('decide')}`,
                          opts: {
                            w: () => pickModel('watch', v.host.typesafe?.model),
                            d: () => pickModel('decide', v.host.typesafe?.model),
                          },
                        })),
                      ),
                    ),
                },
              ]
            : []
          // [factory.release] signoff: the candidate R5 waits on, the human's sign-off (factory.release_signoff), under its rows
          const so = r.signoff?.[id],
            signoff: Item[] = so
              ? [
                  {
                    id: `${host}/${id}/signoff`,
                    left: `  ${t('factory.signoff', { sha: short(so) })}`,
                    right: '',
                    fg: C.accentText,
                    keep: true,
                    run: () => run(call(host, 'factory.release_signoff', { project: id, sha: so }).then(reload)),
                  },
                ]
              : []
          return [
            head,
            ...laneOrder(items).map((i): Item => {
              const chat = state.hosts.find((h) => h.name === host)?.sessions.find((x) => x.id === i.session)
              const open = chat ? () => tabTo(key(host, chat.id)) : undefined
              const waiting = i.state === 'waiting-human',
                pr = i.state === 'pr',
                running = RUNNING.includes(i.state),
                gate = GATE.includes(i.state),
                delivered = i.state === 'delivered'
              const toPr = waiting && toPrOk(i, r.configured[id]) // the human's, over the inspector
              // Its question (answered in its chat) or watchdog note first: what needs the human now.
              // Its links (blocked: its reason names what it waits for); who waits for it is the app's card alone (a PR's URL fills the row).
              const role = (a: string) => a.replace(/^role(\+report)?:/, '')
              // The product's decision on it: with the product (or under watch), or the human's to confirm (y / n on a gate row).
              const d = (r.decisions ?? []).find((x) => x.project === id && x.key === i.key),
                ruling = d?.pending && d.outcome !== 'escalated' ? d : undefined
              const product = d && !d.pending && t(`factory.outcome.${d.outcome}`) // pending: its reason says so
              const confirm = (ok: boolean) => () =>
                run(call(host, 'factory.confirm', { project: id, decision: ruling!.id, ok }))
              const why = [
                product,
                i.ask && `? ${i.ask.questions[0]?.text ?? ''}`,
                i.dispute && t('factory.disputes', { id: i.dispute.criterion }),
                i.asking && t('factory.asksTo', { to: i.asking.to === 'human' ? t('factory.human') : i.asking.to }),
                delivered && i.acceptor !== 'human' && t('factory.roleAccepts', { role: role(i.acceptor) }),
                i.acceptedBy?.startsWith('role:') && t('factory.acceptedBy', { who: role(i.acceptedBy) }),
                i.watch,
                ...(i.blocked ? [] : i.blockedBy.map((k) => t('factory.after', { key: k }))),
                i.spawnedFrom && t('factory.from', { key: i.spawnedFrom }),
                i.state === 'accepted' && i.acceptedBy !== 'human' ? null : i.reason,
              ]
                .filter(Boolean)
                .join(' · ') // a role's: who accepted it is the row, its note the choice's
              const verdict = (v: 'go' | 'kill') => () =>
                run(call(host, 'factory.gate', { project: id, key: i.key, verdict: v }))
              // A write batch: its rows, checked unless unchecked here (a digit toggles one) or changed in the tracker since;
              // an edit's diff, the rest the agent's text fenced (shown, never rendered). g applies the checked ones in order.
              const writesPop = (off: number[], at = Date.now()): void => {
                const ws = i.writes!,
                  rows = ws.flatMap((w, n) => (w.changed || off.includes(n) ? [] : [n]))
                const doc = writesDoc(ws, off)
                const flip = (o: number[], n: number) =>
                  ws[n]?.changed ? o : o.includes(n) ? o.filter((x) => x !== n) : [...o, n]
                const toggle = (n: number) => () => writesPop(flip(off, n), 0)
                // t: any rows by number (a batch holds up to 30; digits reach the first 9)
                const pick = () =>
                  setPop({
                    k: 'rename',
                    text: t('factory.writes.pickRows', { of: ws.length }),
                    q: '',
                    save: async (v) =>
                      writesPop(
                        v
                          .split(/[\s,]+/)
                          .map(Number)
                          .filter((n) => Number.isInteger(n) && n >= 1 && n <= ws.length)
                          .reduce((o, n) => flip(o, n - 1), off),
                        0,
                      ),
                  })
                pop({
                  k: 'choose',
                  at,
                  text: `${i.key}: ${titleOf(i)} · ${t('factory.writes.checked', { n: rows.length, of: ws.length })}`,
                  doc,
                  hint: `↑↓ ${t('factory.scroll')} · 1–${Math.min(9, ws.length)} ${t('factory.writes.toggle')} · t ${t('factory.writes.pick')} · g ${t('factory.writes.apply')} · k ${t('factory.kill')}`,
                  opts: {
                    ...Object.fromEntries(ws.slice(0, 9).map((_, n) => [String(n + 1), toggle(n)])),
                    t: pick,
                    ...(rows.length && {
                      g: () => run(call(host, 'factory.gate', { project: id, key: i.key, verdict: 'go', rows })),
                    }),
                    k: verdict('kill'),
                  },
                })
              }
              const accept = (v: 'accept' | 'reject' | 'seen') => () =>
                run(call(host, 'factory.accept', { project: id, key: i.key, verdict: v }))
              const dispute = (v: 'keep' | 'drop') => () =>
                run(call(host, 'factory.dispute', { project: id, key: i.key, verdict: v }))
              // its popup's: the latest verdict and its inspector chat's agent and model, as the app's card
              const insp = i.inspector
                ? state.hosts.find((h) => h.name === host)?.sessions.find((x) => x.id === i.inspector)
                : undefined
              const facts = {
                verdict: i.verdict,
                verdictBy: insp && `${insp.agent} ${insp.model ?? t('common.default')}`,
              }
              const scroll = i.verdict || i.dispute ? `↑↓ ${t('factory.scroll')} · ` : ''
              // The app's queue row: key, pips, title (its epic's key and title), where it stands with its state pip, its spend (short);
              // the needs-you accent, the blocked red. Where it stands takes what the row leaves past the key and pips (the
              // popup's inner width less the mark and pip): those are never cut away behind it, the title may be.
              const st = standing(i, items, c),
                sp = spent(i.turns, i.costUsd, true)
              // Its first view: v in its popup opens it; its last build's state a glyph on the row (◆ ready, ◌ building, ✕ failed).
              // Its views: v in its popup opens the one, or chooses among several; each last build a glyph (◆ ready, ◌ building, ✕ failed).
              const vns = viewsOf(host, id),
                vstate = (name: string) => i.views?.find((x) => x.name === name)?.state
              const vtag = vns
                .filter(vstate)
                .map((n) => `${{ ready: '◆', building: '◌', failed: '✕' }[vstate(n)!]} ${n}  `)
                .join('')
              const vopen = (name: string) => openView(host, { project: id, key: i.key, name })
              const v = () =>
                vns.length === 1
                  ? vopen(vns[0]!)
                  : viewsPop(
                      t('view.chooser', { key: i.key }),
                      vns.map((name) => ({
                        name,
                        state: vstate(name),
                        open: () => vopen(name),
                        rebuild: () => rebuildView(host, { project: id, key: i.key, name }, i.key),
                      })),
                    )
              // its class (c in its popup, not a write batch's): a digit picks one, factory.class
              const names = classNames(c)
              const classPop = () =>
                setPop({
                  k: 'choose',
                  at: Date.now(),
                  text: `${i.key}: ${i.class ? classTip(i) : t('factory.class')}`,
                  hint: names.map((x, n) => `${n + 1} ${x}`).join(' · '),
                  opts: Object.fromEntries(
                    names.map((x, n) => [
                      String(n + 1),
                      () => run(call(host, 'factory.class', { project: id, key: i.key, class: x })),
                    ]),
                  ),
                })
              // needs you: why it runs (its epic, the goal) under what it asks, as the app's entry
              const pop = (y: Extract<Pop, { k: 'choose' }>) => {
                const x0 = needsHuman(i)
                  ? { ...y, text: `${y.text}\n${t('factory.chain', { chain: chainOf(i, c?.product?.goal) })}` }
                  : y
                const x =
                  classable(i) && !i.writes
                    ? {
                        ...x0,
                        hint: `${x0.hint ? `${x0.hint} · ` : ''}c ${t('factory.classSet', { cls: i.class ?? '—' })}`,
                        opts: { ...x0.opts, c: classPop },
                      }
                    : x0
                setPop(
                  vns.length
                    ? { ...x, hint: `${x.hint ? `${x.hint} · ` : ''}v ${t('view.key')}`, opts: { ...x.opts, v } }
                    : x,
                )
              }
              const left = `${(i.run > 1 ? `${i.key}#${i.run}` : i.key).padEnd(9)} ${pipText(i)} ${i.class ? `${i.class} · ` : ''}${titleOf(i)}${i.parent ? ` · ${epicOf(i)}` : ''}`
              return {
                id: `${host}/${id}/${i.key}`,
                view: () =>
                  run(showTicket(i.key, findProject(host, id)?.origin ?? undefined, undefined, { host, project: id })),
                glyph: statePip(i.state),
                left,
                right: `${vtag}${cut(st.text, Math.max(8, Math.min(cols - 4, 100) - 4 - 5 - Math.min(width(left), 20) - width(sp) - width(vtag) - 2))}  ${sp}`,
                fg:
                  st.tone === 'need'
                    ? C.accentText
                    : st.tone === 'blocked'
                      ? C.err
                      : laneOf(i) === 'done'
                        ? C.dim
                        : undefined,
                run: delivered
                  ? () =>
                      pop({
                        k: 'choose',
                        at: Date.now(),
                        text: `${i.key}: ${t('factory.delivered')}`,
                        card: titleOf(i),
                        doc: i.result ?? '',
                        hint: `↑↓ ${t('factory.scroll')} · a ${t('factory.accept')} · r ${t('factory.reject')}${open ? ` · o ${t('tui.k.open')}` : ''}`,
                        opts: { a: accept('accept'), r: accept('reject'), ...(open && { o: open }) },
                      })
                  : i.report
                    ? () =>
                        pop({
                          k: 'choose',
                          at: Date.now(),
                          text: `${i.key}: ${t('factory.report', { role: role(i.acceptedBy ?? '') })}${i.reason ? ` (${i.reason})` : ''}`,
                          card: titleOf(i),
                          doc: i.result ?? '',
                          hint: `↑↓ ${t('factory.scroll')} · s ${t('factory.seen')}`,
                          opts: { s: accept('seen') },
                        })
                    : gate && i.writes
                      ? () => writesPop([])
                      : gate
                        ? () =>
                            pop({
                              k: 'choose',
                              at: Date.now(),
                              text: `${i.key}: ${i.prompt.split('\n')[0]} (${why})`,
                              // the product's reason and its text (a model's), fenced: shown, never rendered
                              ...(ruling && {
                                card: ruling.matter,
                                note: '',
                                doc: [ruling.reason, ...(ruling.text ? ['', '```', ruling.text, '```'] : [])].join(
                                  '\n',
                                ),
                              }),
                              hint: `${ruling ? `↑↓ ${t('factory.scroll')} · y ${t('factory.confirm')} · n ${t('factory.rejectDecision')} · ` : ''}g ${t('factory.go')} · k ${t('factory.kill')}`,
                              opts: {
                                g: verdict('go'),
                                k: verdict('kill'),
                                ...(ruling && { y: confirm(true), n: confirm(false) }),
                              },
                            })
                        : running
                          ? () =>
                              pop({
                                k: 'choose',
                                at: Date.now(),
                                text: `${i.key}: ${why || t(`factory.state.${i.state}`)}`,
                                ...(i.asking && !i.dispute && { ask: i.asking }),
                                ...facts,
                                ...(i.dispute && { dispute: i.dispute }),
                                hint: `${scroll}${i.dispute ? `k ${t('factory.keep')} · d ${t('factory.dropCriterion')} · ` : ''}s ${t('factory.stop')}${open ? ` · o ${t('tui.k.open')}` : ''}`,
                                opts: {
                                  ...(i.dispute && { k: dispute('keep'), d: dispute('drop') }),
                                  s: () => run(call(host, 'factory.stop', { project: id, key: i.key })),
                                  ...(open && { o: open }),
                                },
                              })
                          : // queued: its ticket's text as the line read it (read only: its kind, criteria and blockers are the ticket's), its link
                            i.state === 'queued'
                            ? () =>
                                pop({
                                  k: 'choose',
                                  at: Date.now(),
                                  text: `${i.key}: ${i.url ?? t(`factory.state.${i.state}`)}`,
                                  doc: i.prompt,
                                  hint: `↑↓ ${t('factory.scroll')}${open ? ` · o ${t('tui.k.open')}` : ''}`,
                                  opts: { ...(open && { o: open }) },
                                })
                            : // its escaped run blocks a release: settled (factory.settle), it no longer does
                              i.unsettled
                              ? () =>
                                  pop({
                                    k: 'choose',
                                    at: Date.now(),
                                    text: `${i.key}: ${st.text}`,
                                    ...facts,
                                    hint: `${scroll}s ${t('factory.settle')}${open ? ` · o ${t('tui.k.open')}` : ''}`,
                                    opts: {
                                      s: () =>
                                        run(call(host, 'factory.settle', { project: id, key: i.key }).then(reload)),
                                      ...(open && { o: open }),
                                    },
                                  })
                              : // held (merged, or accepted in its window): an escaped defect told (factory.escape), its reason required, as the app's row
                                escapable(i)
                                ? () =>
                                    pop({
                                      k: 'choose',
                                      at: Date.now(),
                                      text: `${i.key}: ${st.text}`,
                                      ...facts,
                                      hint: `${scroll}e ${t('factory.escape')}${open ? ` · o ${t('tui.k.open')}` : ''}`,
                                      opts: {
                                        e: () =>
                                          setPop({
                                            k: 'rename',
                                            text: `${i.key}: ${t('factory.escapeWhy')}`,
                                            q: '',
                                            save: (why) =>
                                              why.trim()
                                                ? call(host, 'factory.escape', {
                                                    project: id,
                                                    key: i.key,
                                                    reason: why.trim(),
                                                  })
                                                    .then(() => call(host, 'factory.list', {}))
                                                    .then((x) => setFac((m) => ({ ...m, [host]: x })))
                                                : Promise.reject(new Error(t('factory.escapeWhy'))),
                                          }),
                                        ...(open && { o: open }),
                                      },
                                    })
                                : (!waiting && !pr) || i.busy
                                  ? open
                                  : () =>
                                      pop({
                                        k: 'choose',
                                        at: Date.now(),
                                        text: `${i.key}: ${i.reason ?? t(`factory.state.${i.state}`)}`,
                                        ...facts,
                                        hint: `${scroll}${waiting ? `q ${t('factory.requeue')} · ` : ''}${toPr ? `p ${t('factory.toPr')} · ` : ''}${acceptable(i, c) ? `a ${t('factory.accept.sha', { sha: short(i.sha!) })} · ` : ''}d ${t('factory.drop')}${open ? ` · o ${t('tui.k.open')}` : ''}`,
                                        opts: {
                                          ...(acceptable(i, c) && { a: accept('accept') }),
                                          ...(waiting && {
                                            q: () =>
                                              run(
                                                call(host, 'factory.resolve', {
                                                  project: id,
                                                  key: i.key,
                                                  to: 'queued',
                                                }),
                                              ),
                                          }),
                                          ...(toPr && {
                                            p: () => (
                                              notify(`${i.key}: ${t('lane.need.busy')}`),
                                              run(call(host, 'factory.resolve', { project: id, key: i.key, to: 'pr' }))
                                            ),
                                          }),
                                          d: () =>
                                            run(
                                              call(host, 'factory.resolve', { project: id, key: i.key, to: 'dropped' }),
                                            ),
                                          ...(open && { o: open }),
                                        },
                                      }),
              }
            }),
            ...signoff,
            ...decision,
          ]
        })
      })
    return rows.length
      ? rows
      : [{ left: Object.keys(fac).length ? t('factory.empty') : t('common.loading'), right: '', fg: C.dim }]
  }

  // ^a: the chat's needs-you answer (client/lane.ts needOf), as /factory gives it; the builder's own question is the
  // composer's already. false: nothing to answer (^a stays the composer's line start).
  const laneAnswer = () => {
    const i = lane?.item,
      n = lane?.pin.need
    if (!cur || !i || !n || n.k === 'watch' || n.k === 'busy') return false
    if (n.k === 'ask') return (focusOn('composer'), true)
    const host = cur.host.name,
      base = { project: i.project, key: i.key }
    const did = (x: Promise<unknown>) => run(x.then(laneBump))
    if (n.k === 'answer')
      setPop({
        k: 'rename',
        text: cut(
          `${i.key}: ${n.question.replace(/\s+/g, ' ')}${n.options ? ` ${n.options.map((o, k) => `${k + 1}. ${o.label}`).join(' · ')}` : ''}`,
          mainW - 8,
        ),
        q: '',
        save: (text) =>
          text.trim()
            ? call(host, 'factory.answer', { ...base, text: askAnswer(text, n.options) }).then(laneBump)
            : Promise.reject(new Error(t('factory.answerField'))),
      })
    else if (n.k === 'resolve') {
      const code = toPrOk(i, lane?.config) // never started: no branch to PR
      setPop({
        k: 'choose',
        at: Date.now(),
        text: `${i.key}: ${needText(n)}`,
        hint: `${code ? `p ${t('factory.toPr')} · ` : ''}q ${t('factory.requeue')} · d ${t('factory.drop')}`,
        opts: {
          ...(code && {
            p: () => (
              notify(`${i.key}: ${t('lane.need.busy')}`),
              did(call(host, 'factory.resolve', { ...base, to: 'pr' }))
            ),
          }),
          q: () => did(call(host, 'factory.resolve', { ...base, to: 'queued' })),
          d: () => did(call(host, 'factory.resolve', { ...base, to: 'dropped' })),
        },
      })
    } else if (n.k === 'dispute')
      setPop({
        k: 'choose',
        at: Date.now(),
        text: `${i.key}: ${needText(n)}`,
        ...(i.dispute && { dispute: i.dispute }), // /factory's block, its evidence too
        hint: `↑↓ ${t('factory.scroll')} · k ${t('factory.keep')} · d ${t('factory.dropCriterion')}`,
        opts: {
          k: () => did(call(host, 'factory.dispute', { ...base, verdict: 'keep' })),
          d: () => did(call(host, 'factory.dispute', { ...base, verdict: 'drop' })),
        },
      })
    else
      setPop({
        k: 'choose',
        at: Date.now(),
        text: `${i.key}: ${needText(n)}`,
        card: titleOf(i),
        doc: i.result ?? '',
        hint: `↑↓ ${t('factory.scroll')} · ${n.k === 'seen' ? `s ${t('factory.seen')}` : `a ${t('factory.accept')} · r ${t('factory.reject')}`}`,
        opts:
          n.k === 'seen'
            ? { s: () => did(call(host, 'factory.accept', { ...base, verdict: 'seen' })) }
            : {
                a: () => did(call(host, 'factory.accept', { ...base, verdict: 'accept' })),
                r: () => did(call(host, 'factory.accept', { ...base, verdict: 'reject' })),
              },
      })
    return true
  }

  // Actions by binding id, given the key; returning false passes the key on (to the next binding, or the input).
  const lostHere = cur ? shared.lost.filter((x) => x.key === cur.key) : []
  const ACT: Record<string, (id?: string) => unknown> = {
    lostCopy: () => {
      const s = lostHere[0] && shared.lostText(lostHere[0].id)
      return s ? copyOut(s) : false
    },
    lostDismiss: () => (lostHere[0] ? shared.dismiss(lostHere[0].id) : false),
    open: () => (w ? focusOn('composer') : at ? setFocus('main') : false),
    info: () => (w ? setFocus('main') : false),
    // A new workspace opens the new-chat form on it, filled in as the form fills itself; esc or its "no chat" row
    // leave the workspace without a chat.
    newWs: () => {
      if (!at) return false
      const host = at.h.name,
        p = at.p
      void run(
        call(host, 'workspace.create', { project: p.id, mode: p.git ? 'worktree' : 'folder' }).then((x) => {
          setWsPick(wsId(host, x.id))
          openForm('new', { host, id: x.id })
        }),
      )
    },
    addProject: () => {
      const hosts = connectedHosts()
      const host = at && hosts.includes(at.h.name) ? at.h.name : hosts[0]
      if (!host) return false
      setPop({ k: 'menu', kind: 'add', q: '~/', idx: 0, host })
    },
    // $VISUAL (else $EDITOR, vi) on the host, in the workspace or project dir; from changes, on the file.
    editor: () => {
      if (!at || (focusRef.current === 'changes' && !file)) return false
      const host = at.h.name,
        dir = w?.dir ?? at.p.path,
        f = focusRef.current === 'changes' ? file!.path : '.'
      void run(
        suspended(() =>
          client.interactive(host, ['sh', '-lc', 'cd "$1" && exec ${VISUAL:-${EDITOR:-vi}} "$2"', 'sh', dir, f]),
        ).then(() => setDiffTick((n) => n + 1)),
      )
    },
    model: () => (cur ? setPop({ k: 'menu', kind: 'models', q: '', idx: 0 }) : false),
    forkTab: () => turnsPick('tab'),
    forkWs: () => turnsPick('workspace'),
    rewind: () => turnsPick('reset'),
    review: () => review(),
    reviewTurn: () => turnsPick('review'),
    findings: () => (cur ? setPop({ k: 'menu', kind: 'findings', q: '', idx: 0 }) : false),
    deliver: () => resolveMsg(true),
    factory: () => setPop({ k: 'menu', kind: 'factory', q: '', idx: 0 }),
    labs: () => setPop({ k: 'menu', kind: 'labs', q: '', idx: 1 }),
    devices: () => {
      if (!readLabs().includes('remote')) return
      void refreshDevices()
      setPop({ k: 'menu', kind: 'devices', q: '', idx: 0 })
    },
    discard: () => resolveMsg(false),
    usage: () => (cur ? setPop({ k: 'menu', kind: 'usage', q: '', idx: 0 }) : false),
    todos: () => (cur ? setPop({ k: 'menu', kind: 'todos', q: '', idx: 0 }) : false),
    hostInfo: () => {
      const host = cur?.host.name ?? at?.h.name ?? connectedHosts()[0]
      return host
        ? setPop({
            k: 'menu',
            kind: 'host',
            q: '',
            idx: Math.max(
              0,
              hostItems(host).findIndex((x) => x.run),
            ),
            host,
          })
        : false
    },
    tasks: () => (cur ? openRun() : false),
    expand: () => (cur ? setOpen((o) => !o) : false),
    trust: () => {
      if (!at) return false
      setPop({ k: 'menu', kind: 'trust', q: '', idx: 0, host: at.h.name, project: at.p.id })
    },
    ticketWs: () => {
      if (!at?.p.git) return false
      setPop({ k: 'menu', kind: 'tickets', q: '', idx: 0, host: at.h.name, project: at.p.id })
      void loadTickets((o) => tickets.list(o), at.p.origin ?? '')
    },
    ticketView: () => {
      const k = at?.w && ticketKey(at.w.branch)
      if (!k) return at?.w ? void notify(t('ticket.none')) : false
      void run(showTicket(k, at!.p.origin ?? undefined, undefined, { host: at!.h.name, project: at!.p.id }))
    },
    tabPrev: () => tabStep(-1),
    tabNext: () => tabStep(1),
    tab: (id) => void tabTo(chats[Number(id?.slice(-1)) - 1]), // never passes: a digit here is a tab, not a panel
    removeWs,
    restoreWs,
    restartHostd,
    moveWs,
    gitFetch: () => gitOp('fetch'),
    gitPull: () => gitOp('pull'),
    gitPush: () => gitOp('push'),
    stackDown: () => stackStep(-1),
    stackUp: () => stackStep(1),
    newChat: () => openForm('new'),
    import: () => openForm('import'),
    rename: () => {
      if (focusRef.current === 'ws' || alsoOf(focusRef.current) === 'ws') {
        if (!at) return false
        if (!w) {
          const host = at.h.name,
            id = at.p.id // a project row: its display name on this host
          return setPop({
            k: 'rename',
            text: t('tui.renameProject', { name: at.p.path }),
            q: at.p.name,
            save: (name) => call(host, 'project.rename', { id, name }),
          })
        }
        const host = at.h.name,
          id = w.id
        setPop({
          k: 'rename',
          text: t('tui.renameWs', { name: w.mode === 'worktree' ? (w.branch ?? w.name) : w.name }),
          q: wsLabel(w),
          save: (label) => call(host, 'workspace.rename', { id, label }),
        })
      } else {
        if (!cur) return false
        const host = cur.host.name,
          session = cur.session.id
        setPop({
          k: 'rename',
          text: t('tui.renameChat', { id: session }),
          q: cur.session.title,
          save: (title) => call(host, 'session.rename', { session, title }),
        })
      }
    },
    remote: () =>
      cur && void run(call(cur.host.name, 'session.remote', { session: cur.session.id, on: !cur.session.remote })),
    removeChat: () => {
      if (!cur) return false
      const { host, session: s } = cur,
        next = neighbour(chats, cur.key)
      // The neighbour tab opens at once; a refused remove leaves the chat's tab where it was.
      setPop({
        k: 'choose',
        text: t('confirm.removeChat', { id: s.id, title: s.title }),
        opts: { y: () => (next && pickChat(next), call(host.name, 'session.remove', { session: s.id })) },
        at: Date.now(),
      })
    },
    interrupt: () =>
      cur && canInterrupt(cur.key, cur.session.status)
        ? void run(call(cur.host.name, 'session.interrupt', { session: cur.session.id }))
        : false,
    native: () => void run(native()),
    views: () => wsViews(),
    shell: () =>
      cur
      && void run(
        suspended(() =>
          client.interactive(cur.host.name, [
            'tmux',
            'new',
            '-A',
            '-s',
            `dd-${cur.session.id}`,
            '-c',
            cur.session.workspace.dir,
          ]),
        ),
      ),
    showMain: () => setFocus('main'),
    changesTab: () => (w ? focusOn('changes') : false),
    scriptsTab: () => (w ? focusOn('scripts') : false),
    // None waiting: a list's ! is the composer's shell mode, as any letter no verb takes.
    approvals: (id) => {
      const l = pendList()
      if (l.length) return approveAt(l[0])
      const qw = waitingAfter(state.selected).find((x) => pendingQuestion(x.key)) // a question is answered in its chat
      if (qw) return (pickChat(qw.key), focusOn('composer'))
      // M-! in an empty composer too: shell mode
      return id === '!' || (id === 'meta+!' && focusRef.current === 'composer' && !inputRef.current?.plainText)
        ? compose('!')
        : notify(t('tui.ap.none'))
    },
    fold: () =>
      ((f) => (f ? toggleFold(f.path) : false))(
        files?.find((x) => x.path === filePathRef.current) ?? files?.[order[0]!],
      ),
    tree: () => setAsTree((x) => !x),
    turnPrev: () => turnStep(-1),
    turnNext: () => turnStep(1),
    base: () => baseStep(),
    checks: () => openChecks(),
    toggle: () => script(false),
    restart: () => script(true),
    next: () => cycle(),
    prev: () => cycle(),
    down: () => move(1),
    up: () => move(-1),
    scrollDown: () => scrollMain(Math.max(1, lines >> 1)),
    scrollUp: () => scrollMain(-Math.max(1, lines >> 1)),
    top: () => (mainRef.current?.scrollTo(0), scrolled()),
    bottom: () => toBottom(),
    filter: () => setFilter({ side: 'ws', q: '', typing: true }),
    palette: () => openPalette(),
    // A list's esc: its filter first, the main view back to its list; else the composer. The composer's: a notice.
    back: () =>
      filter
        ? setFilter(null)
        : focusRef.current === 'main'
          ? setFocus(side === 'chats' ? 'composer' : side)
          : focusRef.current !== 'composer' && cur
            ? focusOn('composer')
            : dismissShown(),
    log: () => setPop({ k: 'menu', kind: 'log', q: '', idx: Math.max(0, activity.length - 1) }),
    help: () =>
      setPop({
        k: 'menu',
        kind: 'help',
        q: '',
        idx: Math.max(
          0,
          helpItems().findIndex((x) => x.run),
        ),
      }),
    // /quit: asks first while a chat has an unsent draft or images (^c ^c does not).
    quit: () => {
      const n = new Set([
        ...[...drafts.current].filter(([, v]) => unbang(v).trim()).map(([k]) => k),
        ...[...atts].filter(([, v]) => v.length).map(([k]) => k),
      ]).size
      if (!n) return exit()
      setPop({ k: 'choose', at: Date.now(), text: tn('tui.quitDrafts', n), opts: { y: () => exit() } })
    },
  }
  function exit() {
    flushSeen()
    r.destroy()
  } // the destroy listener exits
  // An event's part not shown (session.dump) in the host's pager, the TUI suspended.
  const dump = (seq: number) => {
    if (!cur) return
    const host = cur.host.name
    void run(
      call(host, 'session.dump', { session: cur.session.id, seq }).then(({ path }) =>
        suspended(() => client.interactive(host, pagerCmd(path))),
      ),
    )
  }
  const openPalette = () => setPop({ k: 'menu', kind: 'palette', q: '', idx: 0 })
  // The palette: every chat and workspace, best match first (store.ts find; nothing typed: the ones waiting first),
  // and the actions: the focused panel's verbs (with their key) and duckdock's / commands. Nothing typed: the chats
  // first. An action whose words hold the query comes before the chats, which match loosely.
  function paletteItems(q: string): Item[] {
    const found = find(q.toLowerCase())
    const hits = (q ? found : [...found.filter((x) => x.session), ...found.filter((x) => !x.session)]).map(
      (x): Item => ({
        left: `${x.mark ? MARK_LOOK[x.mark].glyph : ' '} ${hitPath(x)}`,
        right: x.session
          ? `${x.session.agent} ${ago(Date.now() - lastActive(x.host.name, x.session))}`
          : t('common.workspace'),
        fg: x.mark === 'input' ? C[MARK_LOOK.input.role] : undefined,
        run: () => (setFilter(null), x.session ? tabTo(x.key) : (pickWs(wsId(x.host.name, x.ws.id)), focusOn('ws'))),
      }),
    )
    const keyed = KEYS.filter(
      (b) => b.footer && (b.ctx.includes(ctx) || (!!also && b.ctx.includes(also))) && live(b) && ACT[b.id],
    ) // not the composer's own (send, newline)
    const omitted = evs?.findLast((e) => e.omitted)
    const acts: Item[] = [
      ...(omitted ? [{ left: t('tui.openOmitted'), right: omitted.omitted!, run: () => dump(omitted.seq) }] : []),
      ...keyed.map((b) => ({ left: t(b.desc ?? b.label), right: keyText(b), run: () => ACT[b.id]?.(b.keys[0]) })),
      // the open chat's workspace's views, by name (the app's palette's)
      ...(cur
        ? viewsOf(cur.host.name, cur.session.workspace.projectId).flatMap((name): Item[] => {
            const h = cur.host.name,
              ws = cur.session.workspace
            return [
              {
                left: t('view.cmd', { name }),
                right: '/views',
                run: () => void run(track(h, ws.id, name, openP(h, { workspace: ws.id, name }))),
              },
              {
                left: t('view.cmdRebuild', { name }),
                right: '/views',
                run: () => void run(track(h, ws.id, name, rebuildP(h, { workspace: ws.id, name }, ws.name))),
              },
            ]
          })
        : []),
      ...Object.entries(SLASH)
        .filter(([, id]) => !keyed.some((b) => b.id === id) && !unlisted(id, q))
        .map(([name, id]) => ({ left: desc(id), right: `/${name}`, run: () => slashRun(name) })),
    ]
    const ql = q.toLowerCase(),
      has = (x: Item) => `${x.left} ${x.right}`.toLowerCase().includes(ql)
    return ql
      ? [
          ...acts.filter(has),
          ...hits,
          ...acts.filter((x) => !has(x) && fuzzy(ql, `${x.left} ${x.right}`.toLowerCase())),
        ]
      : [...hits, ...acts]
  }
  // Tab: between the two zones, the workspaces list and the main view's tab (a chat's composer, the changes' or
  // scripts' list). No chat open: the changes.
  const cycle = () => {
    const f = focusRef.current
    if (f !== 'ws' && !(f === 'main' && side === 'ws')) return focusOn('ws')
    const to: Focus | undefined =
      at?.w && mainTab !== 'chats' ? mainTab : cur ? 'composer' : at?.w ? 'changes' : undefined
    return to ? focusOn(to) : false
  }
  const ctx = ctxOf(focus),
    also = alsoOf(focus)

  // Keys that do something here: no chat open, no chat verbs but new chat and import; a row's own by the row.
  const stack = w ? wsStack(at.h, w, st) : undefined
  const live = (b: Binding) =>
    (cur
      || (ctx !== 'chats' && ctx !== 'main')
      || !b.ctx.includes('chats')
      || b.id === 'newChat'
      || b.id === 'approvals')
    && (b.id === 'approvals'
      ? pendList().length > 0
      : b.id === 'changesTab' || b.id === 'scriptsTab'
        ? !!w
        : b.id === 'interrupt'
          ? !!cur && canInterrupt(cur.key, cur.session.status)
          : b.id === 'forkTab' || b.id === 'forkWs' || b.id === 'rewind'
            ? !!cur && !midTurn(cur.session.status)
            : b.id === 'restoreWs'
              ? !!w?.archivedAt
              : b.id === 'restartHostd'
                ? !!at?.h.connected
                : b.id === 'tasks'
                  ? details.length > 0
                  : b.id === 'lostCopy' || b.id === 'lostDismiss'
                    ? lostHere.length > 0
                    : b.id === 'moveWs'
                      ? w?.mode === 'worktree' && !w.archivedAt
                      : b.id === 'gitFetch' || b.id === 'gitPull' || b.id === 'gitPush'
                        ? !!st?.branch && !!st.origin && !w?.archivedAt
                        : b.id === 'checks'
                          ? !!stack?.pr
                          : b.id === 'stackDown' || b.id === 'stackUp'
                            ? !!stack?.stack
                            : true)
  // A cheat sheet: the focused context's keys (those that act now, enter runs one), the other contexts', then
  // anywhere's (global and the main view's, runnable too); each binding once, under the first section that shows it.
  const helpItems = (): Item[] => {
    const first: Ctx = ctx === 'main' ? (also ?? 'chats') : ctx,
      seen = new Set<Binding>()
    const name = (c: Ctx) =>
      c === 'chats' ? t('tui.h.message') : c === 'global' ? t('tui.h.anywhere') : t(`tui.p.${c}`)
    return [
      ...verItems(cur?.host.name ?? at?.h.name),
      ...(
        [first, ...(['chats', 'ws', 'changes', 'scripts'] as const).filter((c) => c !== first), 'global'] as Ctx[]
      ).flatMap((c) => {
        const here = c === first || c === 'global'
        const rows = (
          c === 'global' ? [...helpKeys(KEYS, 'global'), ...helpKeys(KEYS, 'main')] : helpKeys(KEYS, c)
        ).filter(
          ({ b }) => (c === 'global' || b.ctx.includes(c)) && !seen.has(b) && (c !== first || live(b)) && !!seen.add(b),
        )
        return rows.length
          ? [
              { left: `── ${name(c)} ──`, right: '', fg: C.text },
              ...rows.map(({ b, keys }) => ({
                left: `${keys.padEnd(7)} ${t(b.desc ?? b.label)}`,
                right: '',
                ...(here && { run: () => ACT[b.id]?.(b.keys[0]) }),
              })),
            ]
          : []
      }),
      { left: `── ${t('tui.h.popups')} ──`, right: '', fg: C.text }, // every popup's grammar
      ...(
        [
          ['abc', 'tui.h.pop0'],
          ['↑↓', 'tui.h.pop1'],
          ['enter', 'tui.h.pop2'],
          ['esc', 'tui.h.pop3'],
          ['esc esc', 'tui.h.pop4'],
        ] as const
      ).map(([k, d]) => ({ left: `${k.padEnd(7)} ${t(d)}`, right: '' })),
    ]
  }
  // T: the project's tickets; one some workspace's branch names opens that workspace.
  const ticketItems = (host: string, id: string): Item[] => {
    const p = findProject(host, id),
      tl = p && state.tickets.get(p.origin ?? '')
    if (!p || !tl) return [{ left: '…', right: '', fg: C.dim }]
    const note = tl.unset
      ? [{ left: t('modal.noTrackers'), right: '', fg: C.dim }]
      : tl.error
        ? [{ left: tl.error, right: '', fg: C.err }]
        : []
    return [
      ...note,
      ...tl.tickets.map((x) => ({
        left: `${x.key} ${x.title}`,
        right: x.state,
        run: () => run(fromTicket(host, p, x)),
        add: () => (setPop(null), run(fromTicket(host, p, x, true))),
        view: () =>
          run(showTicket(x.key, p.origin ?? undefined, () => run(fromTicket(host, p, x)), { host, project: p.id })),
      })),
    ]
  }
  // →/t: a ticket's page (lane.ts), a popup over the one it was opened from (esc back): its factory item read from
  // every connected host's line. o opens it in the browser, s (start: the T list's) as enter there, b the first open
  // blocker's page, c the item's chat, f (the factory's lab on; line: the project it is read in) its readiness card; the
  // needs-you bar's keys answer it in place, and the page is read again.
  type Lists = { h: string; r: Result<'factory.list'> }[]
  const factoryLists = () =>
    Promise.all(
      connectedHosts().map((h) =>
        call(h, 'factory.list', {}).then(
          (r) => ({ h, r }),
          () => null,
        ),
      ),
    ).then((ls) => ls.filter((x) => x !== null))
  type Line = { host: string; project: string }
  const roundsOf = (lists: Lists, k: string) => roundsFor(lists, k, (h, p) => call(h, 'factory.reviews', p))
  // Under the popup open now, or the menu whose row asked for it (closed by now); again: in its own place (keep).
  async function showTicket(k: string, origin?: string, start?: () => unknown, line?: Line, keep?: { up?: Pop }) {
    const was = popRef.current,
      up = keep ? keep.up : (was ?? opener.current ?? undefined)
    const [v, lists] = await Promise.all([tickets.view(k, origin), factoryLists()])
    const reviews = await roundsOf(lists, k)
    if (popRef.current !== was) return // another popup since
    setPop(lanePop(k, origin, start, up, v, lists, Date.now(), line, reviews))
  }
  // f on a ticket: the readiness card (factory.ready), the app's as markdown; p puts the ready ones on the line by key
  // alone, none ready: no p.
  async function toLine(line: Line, k: string) {
    const up = popRef.current ?? undefined,
      r = await call(line.host, 'factory.ready', { project: line.project, key: k })
    if (popRef.current !== (up ?? null)) return
    const ready = r.rows.filter((x) => x.ready),
      put = async () => {
        const unready: string[] = [] // left at the gate by a fact only enqueue checks (a blocker cycle)
        for (const x of ready)
          (await call(line.host, 'factory.enqueue', { project: line.project, key: x.key })).items.forEach(
            (i) => i.reason?.startsWith('not ready: ') && unready.push(`${i.key}: ${i.reason}`),
          )
        notify(
          unready.length
            ? unready.join('; ')
            : `✓ ${ready.map((x) => x.key).join(', ')} · ${t('factory.state.queued')}`,
        )
      }
    setPop({
      k: 'choose',
      at: Date.now(),
      up,
      title: t('factory.enqueue'),
      text: `${r.key} ${r.title}`,
      note: t('factory.ready.settings'),
      doc: readyDoc(r, `${findProject(line.host, line.project)?.name ?? line.project} · ${line.host}`),
      hint: `↑↓ ${t('factory.scroll')}${ready.length ? ` · p ${r.epic ? t('factory.ready.putAll', { n: ready.length }) : t('factory.ready.put')}` : ''}`,
      opts: ready.length ? { p: () => run(put()) } : {},
    })
  }
  // e on a ticket (client/ticket-edit.ts): the ticket as one file in a blob on host, $VISUAL on it there (the changes
  // view's editor path), read back: the first line the title, the rest the description. Empty: canceled; changed in
  // the tracker since v was read: nothing written, what changed said.
  const editOps = { view: tickets.view, edit: tickets.edit, move: tickets.moveTo, link: tickets.link }
  const saidChanged = (key: string, c: Changed[]) =>
    notify(t('ticket.changed', { key, fields: c.map((x) => t(`ticket.f.${x.field}`)).join(', ') }))
  async function editTicket(host: string | undefined, v: TicketView, origin?: string) {
    if (!host) return void notify(t('tui.noHost'))
    const { token, path } = await call(host, 'blob.write', {
      offset: 0,
      data: Buffer.from(fileOf(v)).toString('base64'),
    })
    await suspended(() => client.interactive(host, ['sh', '-lc', 'exec ${VISUAL:-${EDITOR:-vi}} "$1"', 'sh', path]))
    const parts: string[] = []
    for (let eof = false, off = 0; !eof;) {
      const r = await call(host, 'blob.read', { token, offset: off })
      ;(parts.push(r.data), (eof = r.eof), (off += Buffer.from(r.data, 'base64').length))
    }
    const e = parseFile(Buffer.concat(parts.map((x) => Buffer.from(x, 'base64'))).toString(), v.body)
    if (!e?.title) return void notify(t('ticket.editCanceled')) // empty, or no title line
    const r = await saveTicket(editOps, v, e, origin)
    if ('changed' in r) return saidChanged(v.ticket.key, r.changed)
    notify(r.wrote.length ? `✓ ${t('ticket.saved', { key: v.ticket.key })}` : t('ticket.unchanged'))
  }
  // l's one link change, held to v as e's edit is
  async function saveLinks(v: TicketView, links: Record<Rel, string[]>, origin?: string) {
    const r = await saveTicket(editOps, v, { title: v.ticket.title, body: v.body, links }, origin)
    if ('changed' in r) return saidChanged(v.ticket.key, r.changed)
    notify(r.wrote.length ? `✓ ${t('ticket.saved', { key: v.ticket.key })}` : t('ticket.unchanged'))
  }
  // The page over these lists; relist: the same page over newer ones (read again every 3 s while it is open).
  function lanePop(
    k: string,
    origin: string | undefined,
    start: (() => unknown) | undefined,
    up: Pop | undefined,
    v: TicketView,
    lists: Lists,
    at: number,
    line?: Line,
    reviews: FactoryReview[] = [],
  ): Pop {
    const c = workCards(state.hosts, state.prs, state.tickets).find((x) => x.key === k) ?? {
      key: k,
      workspaces: [],
      prs: [],
    }
    const f = itemOf(lists, k)
    const i = f?.i,
      host = f?.h ?? '',
      again = () => showTicket(k, origin, start, line, { up })
    const toLineKey = line && readLabs().includes('factory') && !onLineOf(i) ? () => run(toLine(line, k)) : undefined // free to go on (factory.enqueue's rule)
    const lane: LaneData = {
      v,
      c,
      i,
      log: f?.log ?? [],
      reviews,
      kids: (key) => lists.flatMap((x) => x.r.items).find((y) => y.key === key),
      cost: 'costUsd' in c && c.costUsd !== undefined ? c.costUsd : i?.costUsd,
    }
    const chat = i && state.hosts.find((h) => h.name === host)?.sessions.find((x) => x.id === i.session)
    const blocker = blockersOf(v, i).list.find((b) => b.open)
    const go = (p: Promise<unknown>) => p.then(again)
    const need = i && needKind(i),
      q = i && { project: i.project, key: i.key }
    const answers: Record<string, () => unknown> =
      !q || !need
        ? {}
        : {
            // the answer typed in a line; the page read again once it is in
            ...(need === 'asking' && {
              a: () =>
                setPop({
                  k: 'rename',
                  text: `${t('factory.question')} ${i!.asking!.question.replace(/\s+/g, ' ')}${i!.asking!.options ? ` ${i!.asking!.options.map((o, k) => `${k + 1}. ${o.label}`).join(' · ')}` : ''}`,
                  q: '',
                  save: (text) =>
                    text.trim()
                      ? call(host, 'factory.answer', { ...q, text: askAnswer(text, i!.asking!.options) }).then(
                          () => void setTimeout(again),
                        )
                      : Promise.resolve(),
                }),
            }),
            ...(need === 'dispute' && {
              k: () => go(call(host, 'factory.dispute', { ...q, verdict: 'keep' })),
              x: () => go(call(host, 'factory.dispute', { ...q, verdict: 'drop' })),
            }),
            ...(need === 'delivered' && {
              a: () => go(call(host, 'factory.accept', { ...q, verdict: 'accept' })),
              r: () => go(call(host, 'factory.accept', { ...q, verdict: 'reject' })),
            }),
            ...(need === 'report' && { n: () => go(call(host, 'factory.accept', { ...q, verdict: 'seen' })) }),
            ...(need === 'waiting' && {
              q: () => go(call(host, 'factory.resolve', { ...q, to: 'queued' })),
              d: () => go(call(host, 'factory.resolve', { ...q, to: 'dropped' })),
            }),
          }
    // The ticket's own acts (the app's TicketActs): m a comment, v a move to one of its tracker's statuses, t a new
    // ticket (title, description, epic: this one unless changed); the page read again after each.
    const tk = v.ticket.key,
      ask = (text: string, q: string, save: (x: string) => Promise<unknown>) => setPop({ k: 'rename', text, q, save })
    const acts: Record<string, () => unknown> = {
      m: () =>
        ask(t('tui.commentOn', { key: tk }), '', (x) =>
          x.trim()
            ? tickets
                .comment(tk, x, origin)
                .then(() => (notify(`✓ ${t('ticket.commented', { key: tk })}`), void setTimeout(again)))
            : Promise.resolve(),
        ),
      // every status the tracker offers, as a menu: type to filter, enter moves
      v: async () => {
        const page = popRef.current ?? undefined,
          sts = (await tickets.statuses(tk, origin)).filter((x) => x.name !== v.ticket.state)
        if (popRef.current !== (page ?? null)) return
        setPop({
          k: 'menu',
          kind: 'statuses',
          up: page,
          q: '',
          idx: 0,
          title: t('tui.moveTitle', { key: tk }),
          rows: sts.map((x) => ({
            left: x.name,
            right: t(`ticket.cat.${x.category}`),
            run: () =>
              run(
                tickets
                  .moveTo(tk, x.id, origin)
                  .then((r) => (notify(`✓ ${t('ticket.moved', { key: tk, state: r.state })}`), again())),
              ),
          })),
        })
      },
      // $VISUAL on a host (the item's, else the line's, else the first connected) on the ticket as one file
      e: () => editTicket(host || line?.host || connectedHosts()[0], v, origin).then(again),
      // its links as a menu: enter on one removes it; the last two rows add one, asking for its key
      l: () => {
        const has = linksOfView(v),
          as = (r: Rel, ks: (l: string[]) => string[]) =>
            run(saveLinks(v, { ...has, [r]: ks(has[r]) }, origin).then(again))
        const addRow = (rel: 'blockedBy' | 'related', label: string) => ({
          left: label,
          right: '',
          run: () =>
            ask(
              t('tui.linkKeyAsk', { key: tk, rel: t(rel === 'blockedBy' ? 'ticket.blockedBy' : 'ticket.related') }),
              '',
              (x) =>
                x.trim() ? (as(rel, (l) => [...l, x.trim().toUpperCase()]), Promise.resolve()) : Promise.resolve(),
            ),
        })
        // that relation alone: another one to the same ticket stays (saveTicket)
        const row = (rel: Rel, label: string, x: Ticket) => ({
          left: `${label} ${x.key} ${x.title}`,
          right: t('tui.linkRemove'),
          run: () => as(rel, (l) => l.filter((k) => k !== x.key)),
        })
        setPop({
          k: 'menu',
          kind: 'statuses',
          q: '',
          idx: 0,
          title: t('tui.linksTitle', { key: tk }),
          rows: [
            ...(v.blockedBy ?? []).map((x) => row('blockedBy', t('ticket.blockedBy'), x)),
            ...(v.blocks ?? []).map((x) => row('blocks', t('ticket.blocks'), x)),
            ...(v.related ?? []).map((x) => row('related', t('ticket.related'), x)),
            addRow('blockedBy', t('tui.linkAddBlocked')),
            addRow('related', t('tui.linkAddRelated')),
          ],
        })
      },
      t: () =>
        ask(t('tui.newTicketTitle'), '', (title) =>
          !title.trim()
            ? Promise.resolve()
            : (ask(
                t('tui.newTicketBody'),
                '',
                (body) => (
                  ask(t('tui.newTicketParent'), tk, (parent) =>
                    tickets
                      .create(
                        [
                          {
                            ref: 'new',
                            title: title.trim(),
                            body,
                            ...(parent.trim() && { parent: parent.trim().toUpperCase() }),
                          },
                        ],
                        origin,
                      )
                      .then((r) => {
                        if (!r.created[0]) throw new Error(r.error ?? 'the ticket was not created')
                        notify(`✓ ${t('ticket.made', { key: r.created[0].key })}`)
                        void setTimeout(again)
                      }),
                  ),
                  Promise.resolve()
                ),
              ),
              Promise.resolve()),
        ),
    }
    return {
      k: 'choose',
      at,
      up,
      title: k,
      text: t('tui.ticketTitle', { key: k, state: v.ticket.state }),
      note: t('tui.ticketNote'),
      doc: '',
      lane,
      relist: async (ls: Lists) => lanePop(k, origin, start, up, v, ls, at, line, await roundsOf(ls, k)), // its rounds read again, the run's as it is now
      hint: [
        `↑↓ ${t('factory.scroll')}`,
        `o ${t('tui.k.open')}`,
        `e ${t('tui.k.edit')}`,
        `m ${t('tui.k.comment')}`,
        `v ${t('tui.k.move')}`,
        `l ${t('tui.k.link')}`,
        `t ${t('tui.k.newTicket')}`,
        start && `s ${t('tui.ticketStart')}`,
        blocker && `b ${blocker.key}`,
        chat && `c ${t('work.openChat')}`,
        toLineKey && `f ${t('factory.toLine')}`,
      ]
        .filter(Boolean)
        .join(' · '),
      opts: {
        o: () => openLink(v.ticket.url),
        ...acts,
        ...(start && { s: start }),
        ...(blocker && { b: () => showTicket(blocker.key, origin, undefined, line) }),
        ...(toLineKey && { f: toLineKey }),
        ...(chat && { c: () => tabTo(key(host, chat.id)) }),
        ...answers,
      },
    }
  }
  // An open ticket page follows its line: answered anywhere (here, the app, the CLI), its needs-you goes; its review
  // rounds follow the PR (hostd caches them a minute: the fallback read is often enough).
  useEffect(() => {
    if (pop?.k !== 'choose' || !pop.relist) return
    let live = true
    const relist = () =>
      void factoryLists()
        .then((ls) => pop.relist!(ls))
        .then((p) => live && setPop((m) => (m === pop ? p : m)))
    const timer = setInterval(relist, FACTORY_FALLBACK_MS),
      off = onFactory(client, relist)
    return () => void ((live = false), clearInterval(timer), off())
  }, [pop])
  // Its own branch (Linear's) or <branchPrefix>eng-123-title; then the new-chat form with the ticket as the message
  // (its key and title), to read and send.
  // breakdown (tab): a draft to break it into tickets, in the ticket's workspace if one has it.
  async function fromTicket(host: string, p: Project, x: Ticket, breakdown = false) {
    const held = state.hosts
      .find((h) => h.name === host)
      ?.workspaces.find((w) => w.projectId === p.id && !w.archivedAt && ticketKey(w.branch) === x.key)
    if (held && !breakdown) return (pickWs(wsId(host, held.id)), focusOn('ws'))
    const w =
      held
      ?? (await call(host, 'workspace.create', {
        project: p.id,
        mode: 'worktree',
        ...(x.branch ? { branch: x.branch } : { name: slugOf(x) }),
        ...(x.title.trim() && { label: x.title.slice(0, 100) }),
      }))
    const v = breakdown
      ? await tickets.view(x.key, p.origin ?? undefined).catch(() => ({ ticket: x, body: '', comments: [] }))
      : undefined
    setWsPick(wsId(host, w.id))
    // its key and title: the agent reads it with ticket_get, the chat's task box shows it (no pasted copy)
    openForm('new', { host, id: w.id }, v ? decomposeDraft(v) : t('lane.startDraft', { key: x.key, title: x.title }))
  }
  const menuItems = (m: Extract<Pop, { k: 'menu' }>): Item[] =>
    m.kind === 'add'
      ? dirItems(m)
      : m.kind === 'palette'
        ? paletteItems(m.q)
        : (m.kind === 'help'
            ? helpItems()
            : m.kind === 'models'
              ? modelItems(m.back)
              : m.kind === 'checks'
                ? checkItems()
                : m.kind === 'host'
                  ? hostItems(m.host!)
                  : m.kind === 'usage'
                    ? usageItems()
                    : m.kind === 'todos'
                      ? todoItems()
                      : m.kind === 'findings'
                        ? findingItems()
                        : m.kind === 'turns'
                          ? turnItems(m.how!)
                          : m.kind === 'trust'
                            ? trustItems(m.host!, m.project!)
                            : m.kind === 'tickets'
                              ? ticketItems(m.host!, m.project!)
                              : m.kind === 'factory'
                                ? factoryItems()
                                : m.kind === 'labs'
                                  ? labsItems()
                                  : m.kind === 'devices'
                                    ? devicesItems()
                                    : m.kind === 'statuses' || m.kind === 'views'
                                      ? (m.rows ?? [])
                                      : activity.map((a) => ({ left: a, right: '' }))
          ).filter((x) => fuzzy(m.q.toLowerCase(), `${x.left} ${x.right}`.toLowerCase()))
  // /factory: the row shown selected is held by its id from the first render it appears in (opened, filtered, loaded).
  useEffect(() => {
    if (pop?.k !== 'menu' || pop.kind !== 'factory' || pop.sel !== undefined) return
    const id = menuItems(pop)[pop.idx]?.id
    if (id) setPop((m) => (m === pop ? { ...m, sel: id } : m)) // a key in the same burst wins
  })

  // A choice's letter picks it (CONFIRM_DELAY after it opened; earlier it is ignored); anything else cancels. A
  // letter other than n that cancels, the choice opened by a letter, means the user was typing: both go to the
  // composer, so a slow "deploy" in the workspaces list is a message, not "eploy". A pick's promise fails as a notice.
  function letter(pop: Extract<Pop, { k: 'choose' }>, c: string) {
    const pick = pop.opts[latin(c)]
    if (pick && Date.now() - pop.at < CONFIRM_DELAY) return
    if (!pick) {
      setPop(pop.up ?? null) // no: back
      if (pop.by && latin(c) !== 'n' && /^[\p{L}\p{N}]/u.test(c)) compose(pop.by + c)
      return
    }
    // A popup the pick opens nests under this one; else, once the pick is done, back to the one this came from.
    opener.current = pop
    let r: unknown
    try {
      r = pick()
    } finally {
      opener.current = null
    }
    const back = () => void (popRef.current === pop && setPop(pop.up ?? null))
    if (r instanceof Promise) void run(r.finally(back))
    else back()
  }
  // esc: back to the popup this one came from; esc esc (ESC_AGAIN), or esc on the first, closes them all.
  function popBack(p: Pop) {
    const now = Date.now(),
      to = now - mode.current.escAt < ESC_AGAIN ? undefined : parentOf(p)
    mode.current.escAt = to ? now : 0 // a closing esc arms nothing (the composer's esc esc clears)
    setPop(to ?? null)
  }
  function popKey(id: string, k: KeyEvent, c: string): boolean {
    const pop = popRef.current
    if (!pop) return false
    if (pop.k === 'approve') return (approveKey(pop, id, k, c), true)
    if (pop.k === 'menu') {
      const items = menuItems(pop)
      const at = selAt(pop, items),
        it = items[at]
      const r = pop.kind === 'add' ? listed(pop) : undefined,
        up = r && parentDir(r.path, r.home)
      if (id === 'escape') popBack(pop)
      else if (id === 'down' || id === 'up') {
        const idx = Math.max(0, Math.min(items.length - 1, at + (id === 'up' ? -1 : 1)))
        setPop({ ...pop, idx, sel: items[idx]?.id })
      } else if (pop.kind === 'add' && id === 'return') it ? it.run?.() : listed(pop) && addProject(pop) // a typed path nothing matched
      else if ((pop.kind === 'add' || pop.kind === 'tickets') && id === 'tab') it?.add?.()
      else if ((pop.kind === 'tickets' || pop.kind === 'factory') && id === 'right') it?.view?.()
      else if (pop.kind === 'views' && k.sequence === 'R') (setPop(pop.back ?? null), it?.add?.())
      else if (pop.kind === 'add' && id === 'backspace' && !pathParts(pop.q).tail && up)
        setPop({ ...pop, q: up, idx: 0, sel: undefined })
      else if (pop.kind === 'add' && (id === 'left' || id === 'right')) {
        const hosts = connectedHosts()
        const host = hosts[(hosts.indexOf(pop.host!) + (id === 'left' ? -1 : 1) + hosts.length) % hosts.length]
        if (host) setPop({ ...pop, host, idx: 0, sel: undefined })
      } else if (id === 'return') {
        if (!it?.keep) setPop(pop.back ?? null)
        opener.current = pop
        try {
          it?.run?.()
        } finally {
          opener.current = null
        }
      } else if (id === 'backspace')
        setPop((m) => (m?.k === 'menu' ? { ...m, q: m.q.slice(0, -1), idx: 0, sel: undefined } : m))
      // Functional: keys typed in one burst arrive before the next render.
      else if (k.sequence.length === 1 && k.sequence >= ' ' && !k.ctrl && !k.meta)
        setPop((m) => (m?.k === 'menu' ? { ...m, q: m.q + k.sequence, idx: 0, sel: undefined } : m))
      return true
    }
    if (pop.k === 'rename') {
      if (id === 'escape') popBack(pop)
      else if (id === 'return') void run(pop.save(pop.q).then(() => setPop((m) => (m === pop ? (pop.up ?? null) : m)))) // back; a save that opened another popup keeps it
      else return false // the input's
      return true
    }
    if (pop.k === 'tasks') {
      if (id === 'escape') popBack(pop)
      else if (id === 'down' || id === 'up' || id === 'j' || id === 'k')
        setPop({
          ...pop,
          idx: Math.max(0, Math.min(details.length - 1, pop.idx + (id === 'up' || id === 'k' ? -1 : 1))),
        })
      else if (id === 'return' && runScript) (setPop(null), setWantScript(runScript), focusOn('scripts'))
      else if (id === 'x' && cur && task?.status === 'running') {
        const host = cur.host.name,
          session = cur.session.id,
          x = task.id
        setPop({
          k: 'choose',
          text: t('tasks.stopAsk', { name: task.description }),
          opts: { y: () => call(host, 'session.stopTask', { session, task: x }) },
          at: Date.now(),
          up: pop,
        })
      }
      return true
    }
    // A choice: one letter; enter never confirms.
    if (pop.k === 'choose') {
      if (id === 'escape') popBack(pop)
      else if (scrolls(pop) && ['up', 'down', 'pageup', 'pagedown'].includes(id))
        docRef.current?.scrollBy(
          id === 'up' ? -1 : id === 'down' ? 1 : (id === 'pageup' ? -1 : 1) * Math.max(1, lines - 8),
        )
      else if (c) letter(pop, c)
      return true
    }
    const fields = formFields(pop)
    const f = fields[Math.min(pop.focus, fields.length - 1)]!
    if (formPrompt(pop) && slashKey(id)) return true // the menu's keys first, esc too
    // In the message, ↑/↓ move between its lines (the textarea's); tab and shift-tab still change fields.
    if (id === 'escape' || (f.key === 'skip' && id === 'return'))
      (id === 'escape' ? popBack(pop) : setPop(null), pop.ws && (pickWs(pop.ws), focusOn('ws')))
    else if (id === 'tab' || id === 'shift+tab' || ((id === 'up' || id === 'down') && !formPrompt(pop))) {
      const d = id === 'up' || id === 'shift+tab' ? -1 : 1
      setPop({ ...pop, focus: (pop.focus + d + fields.length) % fields.length })
    } else if (f.key === 'skip') return !!c || id === 'm'
    else if (f.shown !== undefined && (id === 'return' || id === 'm'))
      setPop({ k: 'menu', kind: 'models', q: '', idx: 0, back: pop })
    else if (f.choices && (id === 'left' || id === 'right')) {
      const i = f.choices.indexOf(pop.values[f.key] ?? '') + (id === 'left' ? -1 : 1)
      const c = f.choices[(i + f.choices.length) % f.choices.length]!
      // another agent: its default model, until m picks one
      setPop({
        ...pop,
        values: {
          ...pop.values,
          [f.key]: c,
          ...(f.key === 'host' && { workspace: defaultWs(c) }),
          ...(f.key === 'agent' && { model: '', effort: '', fast: '' }),
        },
      })
    } else if (f.choices && id === 'return') void run(submitForm(pop, pop.values))
    else return false
    return true
  }

  // The key router (route in keys.ts): the double esc and the double ^c live in mode.
  const mode = useRef<Mode>({ escAt: 0, quitAt: 0 })
  // Typed or pasted while no input had focus: into the composer of the selected chat. Focused at once, so the
  // rest of a burst (before the next render) lands in it.
  function compose(s: string) {
    if (!cur) return void notify(t('tui.noChatToType'))
    const text = (drafts.current.get(cur.key) ?? '') + s
    drafts.current.set(cur.key, text)
    if (inputRef.current)
      (inputRef.current.setText(unbang(text)), inputRef.current.gotoBufferEnd(), inputRef.current.focus())
    setBang(isShell(text)) // setText of the same text fires no change
    focusOn('composer')
  }
  const printable = (k: KeyEvent) =>
    !k.ctrl && !k.meta && k.sequence.length === 1 && k.sequence >= ' ' && k.sequence !== '\x7f' ? k.sequence : ''

  function handle(id: string, k: KeyEvent): boolean {
    const c = printable(k),
      focus = focusRef.current
    if (id !== 'escape') mode.current.escAt = 0 // esc esc: two in a row, nothing between
    // "Other…" is modal: its field takes every key (no verb, no draft) but esc (back to the options), ^v and quitting.
    if (questing && qRef.current.other && !popRef.current) {
      if (id === 'escape') return (setQ({ other: false, typed: '', at: Date.now() }), true)
      if (id === 'ctrl+v') return (pasteClip(), true)
      if (id !== 'ctrl+c' && id !== 'ctrl+q') return false
    }
    if (!popRef.current && !filter?.typing) {
      // The prompt's keys only while its composer has focus (live: tab may have left it earlier in this burst).
      if (asking && focus === 'composer' && promptKey(id, c, !!k.repeated || k.eventType === 'repeat')) return true
      if (questing && focus === 'composer' && questionKey(id, c, !!k.repeated || k.eventType === 'repeat')) return true
      // ? on an empty composer: the keys (as in Claude Code); a list's ? is its binding's.
      if (
        c === '?'
        && focus === 'composer'
        && !questing
        && !inputRef.current?.plainText
        && !(cur && drafts.current.get(cur.key))
      )
        return (ACT.help!(), true)
    }
    // esc and tab in the composer are its slash popup's first (close, complete).
    if ((id === 'escape' || id === 'tab') && focus === 'composer' && !popRef.current && slashKey(id)) return true
    if (id === 'ctrl+a' && !popRef.current && laneAnswer()) return true
    const pics = !!cur && !!atts.get(cur.key)?.length
    const r =
      id === 'ctrl+c' || id === 'ctrl+q' || (!popRef.current && !filter?.typing)
        ? route(mode.current, {
            focus: focus === 'composer' ? 'composer' : ctxOf(focus),
            id,
            ch: c,
            text: !popRef.current && !!inputRef.current && (!!inputRef.current.plainText || pics),
            working: !!cur && canInterrupt(cur.key, cur.session.status),
            now: Date.now(),
            also: alsoOf(focus),
          })
        : null
    if (r === 'quit') return (exit(), true)
    if (r === 'quitArm') return (notify(t('tui.quitAgain')), true)
    if (r === 'clearArm') return (notify(t('tui.escAgain')), true)
    if (r === 'clear') {
      inputRef.current?.setText('')
      if (pics) setAtts(cur!.key, [])
      return true
    }
    if (popRef.current) return popKey(id, k, c)
    if (filter?.typing) {
      if (id === 'escape') setFilter(null)
      else if (id === 'return') setFilter({ ...filter, typing: false })
      else if (id === 'down' || id === 'up') move(id === 'up' ? -1 : 1)
      else return false
      return true
    }
    if (r === 'paste') return (pasteClip(), true)
    if (r === 'interrupt') return (ACT.interrupt!(), true)
    if (r === 'compose') return (pending || (quest && !qRef.current.other) ? focusOn('composer') : compose(c), true) // its prompt: typing is not an answer
    if (r === 'input') {
      // ⌫ right after a placeholder takes it whole, and so its image
      const ta = inputRef.current,
        o = ta?.cursorOffset ?? 0
      // ⌫ in an empty composer leaves shell mode
      if (id === 'backspace' && cur && ta && !ta.plainText && isShell(drafts.current.get(cur.key)))
        return (drafts.current.set(cur.key, ''), setBang(false), true)
      const n =
        id === 'backspace' && cur && ta && !ta.hasSelection()
          ? tagBefore(ta.getTextRange(Math.max(0, o - 16), o), attsRef.current.get(cur.key) ?? [])
          : 0
      if (n) {
        for (let i = 0; i < n; i++) ta!.deleteCharBackward()
        return true
      }
      if (slashKey(id)) return true
      if (id === 'down' && !ta?.plainText && runLines.length) return (openRun(), true)
      return (id === 'up' || id === 'down') && histKey(id === 'up')
    }
    const ctx = ctxOf(focusRef.current),
      before = popRef.current
    const done = dispatch(KEYS, ctx, id, (b) => ACT[b.id]?.(id) as boolean, alsoOf(focusRef.current))
    // A choice a letter opened remembers it: cancelled by a letter, the two were typing (see letter).
    const p = popRef.current as Pop | null // ACT may have opened one
    if (c && p !== before && p?.k === 'choose') setPop({ ...p, by: c })
    return done || !!c
  }

  // Keys and pastes run against this render's state (cur, at, the palette's rows, ACT's closures). One that arrives
  // after an earlier one in its burst changed the chat, workspace, focus or popup waits for the next render and runs
  // then, against the new state, as do those after it (in order); so a burst never acts on the chat it left.
  const stuck = useRef(false) // DUCKDOCK_TEST_STALL=queue
  const stale = () => {
    const x = selection()
    return (
      stuck.current
      || x.cur?.key !== cur?.key
      || x.wsCur !== wsCur
      || focusRef.current !== focus
      || popRef.current !== pop
    )
  }
  const queue = useRef<({ k: KeyEvent } | { paste: PasteEvent })[]>([])
  const [, rerender] = useState(0)
  const deferred = (e: { k: KeyEvent } | { paste: PasteEvent }) => {
    if (!queue.current.length && !stale()) return false
    queue.current.push(e)
    rerender((n) => n + 1)
    return true
  }
  // A replayed key or paste nobody took goes where OpenTUI would have sent it: the focused input.
  const replay = (e: { k: KeyEvent } | { paste: PasteEvent }) => {
    const f = r.currentFocusedRenderable
    if ('k' in e) return void (handle(keyId(e.k), e.k) || f?.handleKeyPress?.(e.k))
    if (!onPaste(e.paste)) f?.handlePaste?.(e.paste)
  }
  useEffect(() => {
    // The first right after a render (as fresh as it gets), then on while nothing went stale again.
    for (let first = true; !stuck.current && queue.current.length && (first || !stale()); first = false)
      replay(queue.current.shift()!)
  })
  useKeyboard((k) => {
    const block = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    // loop: the title says when the block began (a write that can't wait for the loop), for the test to time from.
    if (STALL && k.name === 'f12')
      return void (STALL === 'loop'
        ? (writeSync(1, '\x1b]2;stalled\x07'), block(10_000))
        : STALL === 'away'
          ? run(suspended(async () => (Bun.spawnSync(['sh', '-c', 'stty raw < /dev/tty']), block(5000))))
          : (stuck.current = true))
    const id = keyId(k)
    // ^c past the queue: a stuck one must not keep the TUI from quitting.
    if ((id !== 'ctrl+c' && deferred({ k })) || handle(id, k)) k.preventDefault()
  })
  // A click on a row selects it as ↑/↓ would, then presses its key (enter; tab for a slash command) once that
  // selection has rendered, so the key sees it.
  const [clicked, setClicked] = useState<{ id: string } | null>(null)
  useEffect(() => {
    if (clicked) (setClicked(null), handle(clicked.id, { sequence: '' } as KeyEvent))
  }, [clicked])
  const press = (id: string) => setClicked({ id })
  const pickRow = (id: string) => {
    if (popRef.current) return // behind a popup: the popup owns the keys
    focusOn('ws')
    pickWs(id)
    press('return')
  }
  const pickScript = (id: string) => void (popRef.current || (focusOn('scripts'), setScriptIdx(Number(id))))
  // ctrl+v: the clipboard's image, else its text (a terminal's own paste is a bracketed one, below).
  function pasteClip() {
    const k = cur?.key,
      q = qRef.current
    if (!k) return
    // "Other…": text only, into its field while it is still open (the paste may land after the question went)
    if (q.other)
      return void run(
        clipText().then((s) => s && qRef.current === q && q.other && !q.done && setQ({ typed: q.typed + s })),
      )
    void run(
      clipImage().then(async (img) => {
        if (img) return attach(k, img)
        const s = await clipText()
        if (s && selectedRow()?.key === k) inputRef.current?.insertText(s)
      }),
    )
  }
  // Text the composer would take whole that is only image paths (dragged files) attaches them instead. true: it did.
  function attachPath(s: string) {
    const ps = cur && !isShell(drafts.current.get(cur.key)) && imagePaths(s) // in a shell command a path is text
    if (!ps) return false
    for (const p of ps) {
      try {
        attach(cur.key, fileImage(p)) // past MAX_IMAGES: refused with a notice
      } catch (e) {
        notify(`✕ ${(e as Error).message}`)
      }
    }
    return true
  }
  // Bracketed paste while no input has focus opens the composer with it; a focused input takes its own.
  usePaste((e) => void ((deferred({ paste: e }) || onPaste(e)) && e.preventDefault()))
  // true: taken (else the focused input's).
  function onPaste(e: PasteEvent) {
    mode.current.escAt = 0
    // A paste on the approval prompt is not an answer, nor a draft: dropped, and the prompt waits again.
    if (prompt.current.id && !popRef.current) return ((prompt.current.at = Date.now()), true)
    if (qRef.current.id && !popRef.current) return qRef.current.other ? false : ((qRef.current.at = Date.now()), true) // "Other…": its field's
    if (focusRef.current === 'composer' && !popRef.current && attachPath(stripAnsiSequences(decodePasteBytes(e.bytes))))
      return true
    if (popRef.current || filter?.typing || focusRef.current === 'composer') return false
    compose(stripAnsiSequences(decodePasteBytes(e.bytes)))
    return true
  }

  function onFilter(v: string) {
    if (!filter?.typing) return
    setFilter({ ...filter, q: v })
    const ids = wsRows(v.toLowerCase()).flatMap((x) => (x.id ? [x.id] : []))
    pickWs(ids.find((id) => id.startsWith('w:')) ?? ids[0]) // a workspace, not its project's row
  }
  // true: the key was the popup's (so neither the textarea nor a panel sees it).
  // The query and list are the text's now, not the render's: a key in the burst that typed the query (a fast
  // "/new⏎") would act on the menu of its first character.
  function slashKey(id: string) {
    const form = formPrompt(popRef.current),
      ta = form ? formRef.current : inputRef.current,
      s = ta?.plainText ?? ''
    const at = ta && (form || !(cur && isShell(drafts.current.get(cur.key)))) ? slashAt(s, caret(ta)) : null
    const q = at?.q ?? null,
      list = q === slashQ ? slashList : slashOf(q, !!at?.from),
      idx = q === slashQ ? slashIdx : 0
    if (!ta || !at || !list.length) return false
    const enter = id === 'return' || id === 'kpenter'
    if (enter && list.some((c) => c.name === q)) return false // complete already: submit sends it
    if (id === 'down' || id === 'up') setSlashIdx((i) => (i + (id === 'down' ? 1 : list.length - 1)) % list.length)
    else if (id === 'tab' || enter) {
      const head = s.slice(0, at.from) + `/${list[Math.min(idx, list.length - 1)]!.name} `
      ta.setText(head) // its end, in the textarea's units, is where the cursor goes back to
      ta.gotoBufferEnd()
      const end = ta.cursorOffset
      ta.setText(head + s.slice(at.to).replace(/^ /, ''))
      ta.cursorOffset = end
    } else if (id === 'escape') setSlashShut(q)
    else return false
    return true
  }
  // ↑/↓ recall this chat's sent messages; an edit makes the recalled text the draft.
  function histKey(up: boolean) {
    const ta = inputRef.current
    if (!ta || !cur || isShell(drafts.current.get(cur.key))) return false
    const h = hist.current.k === cur.key ? hist.current : (hist.current = { k: cur.key, i: -1, draft: '', shown: '' })
    const sent = (state.events.get(cur.key) ?? []).flatMap((e) => (e.type === 'user' ? [e.text] : [])).reverse()
    const i = recall(sent.length, h.i, up, ta.logicalCursor.row, ta.lineCount)
    if (i === null) return false
    if (h.i < 0) h.draft = ta.plainText
    h.i = i
    h.shown = i < 0 ? h.draft : sent[i]!
    ta.setText(h.shown)
    ta.gotoBufferEnd()
    return true
  }
  function onText() {
    const ta = inputRef.current
    if (!ta || !cur) return
    // a recalled message is not the draft: switching chats mid-recall keeps the draft
    const h = hist.current,
      recalling = h.k === cur.key && h.i >= 0 && ta.plainText === h.shown
    if (h.i >= 0 && !recalling) h.i = -1
    const shell = isShell(drafts.current.get(cur.key))
    // a leading "!" turns shell mode on and goes from the text (this runs again for the setText)
    if (!recalling && !shell && isShell(ta.plainText))
      return void (drafts.current.set(cur.key, ta.plainText), ta.setText(unbang(ta.plainText)), ta.gotoBufferEnd())
    const d = recalling ? h.draft : (shell ? '!' : '') + ta.plainText,
      xs = attsRef.current.get(cur.key) ?? []
    drafts.current.set(cur.key, d)
    if (kept(d, xs).length < xs.length) setAtts(cur.key, kept(d, xs)) // a placeholder edited away drops its image
    reslash()
    setBang(isShell(d))
    setInRows(textRows(ta))
  }
  // The word at the cursor: typed, or the cursor moved onto or off it.
  function reslash() {
    if (formPrompt(popRef.current)) {
      const fa = formRef.current
      return void setSlash(fa ? slashAt(fa.plainText, caret(fa)) : null)
    }
    const ta = inputRef.current
    if (ta && cur) setSlash(isShell(drafts.current.get(cur.key)) ? null : slashAt(ta.plainText, caret(ta)))
    else setSlash(null)
  }
  const answering = useRef(new Set<Key>()) // chats whose factory.answer is under way (submit)
  function submit() {
    if (!cur) return
    if (hist.current.i >= 0 && inputRef.current)
      ((hist.current.i = -1), drafts.current.set(cur.key, inputRef.current.plainText)) // sending a recalled one
    else onText() // OpenTUI reports an edit on a microtask: keys typed in this enter's burst are not in the draft yet
    const value = drafts.current.get(cur.key) ?? ''
    const k = cur.key,
      imgs = kept(value, attsRef.current.get(k) ?? [])
    if (!value.trim() && !imgs.length) return
    if (isShell(value)) {
      const command = value.slice(1).trim()
      if (command)
        void run(
          call(cur.host.name, 'session.shell', { session: cur.session.id, command }).then(() => {
            if (drafts.current.get(k) !== value) return // typed on meanwhile
            drafts.current.delete(k)
            if (selectedRow()?.key === k) (inputRef.current?.setText(''), setBang(false))
          }),
        )
      return
    }
    // A typed path to an image: attached (its placeholder replacing the path), not sent.
    if (imagePaths(value)) return void (drafts.current.delete(k), inputRef.current?.setText(''), attachPath(value))
    // duckdock's own: a binding's action, the draft gone.
    const name = value.trim().slice(1)
    if (value.trim().startsWith('/') && Object.hasOwn(SLASH, name)) {
      drafts.current.delete(k)
      inputRef.current?.setText('')
      return slashRun(name)
    }
    // /dismiss <finding> <reason>: a finding of the chat's review (the one a reviewer chat reviews); refused: the text stays.
    const dm = /^\/dismiss\s+(\S+)\s+([\s\S]+)$/.exec(value.trim())
    if (dm)
      return void run(
        call(cur.host.name, 'workspace.review_dismiss', {
          session: cur.session.reviewOf ?? cur.session.id,
          finding: dm[1]!,
          reason: dm[2]!.trim(),
        }).then(() => {
          if (drafts.current.get(k) !== value) return
          drafts.current.delete(k)
          if (selectedRow()?.key === k) inputRef.current?.setText('')
        }),
      )
    // As in the app; refused: the text stays.
    if (value.trim() === '/compact')
      return void run(
        call(cur.host.name, 'session.compact', { session: cur.session.id }).then(() => {
          if (drafts.current.get(k) !== value) return // typed on meanwhile
          drafts.current.delete(k)
          if (selectedRow()?.key === k) inputRef.current?.setText('')
        }),
      )
    // A line builder asking the human: the prompt (its ? mark) answers it (factory.answer), as the app's card does, one
    // send at a time; refused, the text stays. A /command goes the usual way; images are no part of an answer.
    const a = asksHuman(cur.session) && !value.trim().startsWith('/') ? cur.session.asking! : undefined
    if (a && imgs.length) return void notify(`✕ ${t('factory.answerNoImages')}`)
    if (a) {
      if (answering.current.has(k)) return
      answering.current.add(k)
      return void run(
        call(cur.host.name, 'factory.answer', { project: a.project, key: a.key, text: askAnswer(value, a.options) })
          .then(() => {
            if (drafts.current.get(k) !== value) return // typed on meanwhile
            drafts.current.delete(k)
            if (selectedRow()?.key === k) inputRef.current?.setText('')
          })
          .finally(() => answering.current.delete(k)),
      )
    }
    const pics = attsRef.current.get(k) ?? []
    drafts.current.delete(k)
    inputRef.current?.setText('')
    if (pics.length) setAtts(k, [])
    // Refused: the text and its images come back, unless the chat got a new draft meanwhile.
    void run(
      call(cur.host.name, 'session.send', {
        session: cur.session.id,
        text: value,
        ...(imgs.length && { images: imgs.map(({ mime, data }) => ({ mime, data })) }),
      }).catch((e) => {
        if (!drafts.current.get(k) && !attsRef.current.get(k)?.length) {
          if (hist.current.k === k) hist.current.i = -1 // a recalled message showing meanwhile gives way
          drafts.current.set(k, value)
          setAtts(k, pics)
          if (selectedRow()?.key === k) (inputRef.current?.setText(value), inputRef.current?.gotoBufferEnd())
        }
        throw e
      }),
    )
  }

  // The workspaces column.
  const sideW = sideCols(cols)
  const scriptRows: Row[] = !w
    ? []
    : [
        textRow('0', t('dock.setup'), setupText(w.setup)),
        ...(list === null
          ? [
              {
                node: () => (
                  <text
                    key="…"
                    fg={C.dim}
                  >
                    …
                  </text>
                ),
              },
            ]
          : []),
        ...(scripts?.for === scriptsKey && scripts.err
          ? [
              {
                node: () => (
                  <text
                    key="err"
                    fg={C.err}
                  >
                    {scripts.err}
                  </text>
                ),
              },
            ]
          : list && !list.length
            ? [
                {
                  node: () => (
                    <text
                      key="none"
                      fg={C.dim}
                    >
                      {t('tui.noRun')}
                    </text>
                  ),
                },
              ]
            : []),
        ...(list ?? []).map((s, i) =>
          textRow(
            String(i + 1),
            `${s.title ?? s.name}${s.default ? ` (${t('common.default')})` : ''}  ${s.command}`,
            scriptState(s),
            s.running ? C.ok : C.text,
          ),
        ),
      ]
  // The changes' totals: N files +A -D · what against (branch and base, or the turn) · ↑ahead ↓behind · dirty.
  const sum = (k: 'added' | 'removed') => files?.reduce((n, f) => n + f[k], 0) ?? 0
  const changesNote =
    (files?.length ? `${tn('diff.files', files.length)} +${sum('added')} −${sum('removed')} · ` : '')
    + (diffPick === ''
      ? t('tui.diffBranch') + vs
      : diffPick === 'u'
        ? t('tui.diffUncommitted')
        : diffPick.startsWith('p:')
          ? t('tui.diffPr', { n: diffPick.slice(2) })
          : diffPick.startsWith('t:')
            ? t('tui.diffTurn', { n: diffPick.slice(2) })
            : t('tui.diffCommit', {
                sha: diffPick.slice(2, 9),
                subject: commits.find((c) => `c:${c.sha}` === diffPick)?.subject ?? '',
              }))
    + (st?.ahead == null ? '' : ` · ↑${st.ahead}${st.behind ? ` ↓${st.behind}` : ''}`)
    + (st?.dirty ? ` · ${t('tui.dirty', { n: st.dirty })}` : '')
  const filterNote = filter ? ` · /${filter.q}` : ''
  const port = w?.port === undefined ? '' : ` · ${t('tui.port', { port: w.port })}`
  // The tabs after the chats': changes with its file count, scripts with ✕ when one failed (setup too), ● while one runs.
  const failed = w?.setup?.state === 'failed' || !!list?.some((s) => s.code != null && s.code !== 0)
  const extra = [
    {
      on: view === 'changes',
      label: t('tui.p.changes'),
      note: files?.length ? String(files.length) : undefined,
      click: () => popRef.current || ACT.changesTab!(),
    },
    {
      on: view === 'scripts',
      label: t('tui.p.scripts'),
      note: failed ? '✕' : w?.running || list?.some((s) => s.running) ? '●' : undefined,
      noteFg: failed ? C.err : C.dim,
      click: () => popRef.current || ACT.scriptsTab!(),
    },
  ]

  // Main view: follows the side panel.
  const mainW = cols - sideW
  let title: string
  let body: ReactNode
  let tabbed = false // the chat view's tabs: in its top border, above a blank row
  let composer: ReactNode,
    slash: ReactNode,
    typed = false,
    segs: Seg[] = [] // the chat's, under the transcript's frame
  if (view === 'chats' || !at) {
    const ws = cur?.session.workspace
    // what its last turn ran (the exact version), else the chat's own choice until a turn ends
    const ran =
      cur
      && state.events
        .get(cur.key)
        ?.flatMap((e) => (e.type === 'turn_end' && e.model ? [e.model] : []))
        .at(-1)
    const id = ran ?? cur?.session.model,
      model = id && shortModel(id)
    const from = cur?.session.handoffFrom // this chat continues that one (session.handoff)
    const src = from ? chatNear(cur!.session.id, from) : undefined
    const of = cur && checkOf(cur.session),
      ofS = of ? chatNear(cur.session.id, of) : undefined // the chat this one checks
    const by = cur ? cur.host.sessions.filter((s) => checkOf(s) === cur.session.id) : [] // the chats that check this one
    const effort = [cur?.session.effort, cur?.session.fast && t('models.fast')].filter(Boolean).join(' · ')
    const lineCall = cur?.session.asking && evs && lineCallOf(evs) // its open factory_ask
    // no chat title: the open tab shows it; model, limits, cost and age are on the status line
    const rv = ws?.review,
      verdict = rv ? `${t('review.chip', { mark: rv.pass === null ? '…' : rv.pass ? '✓' : '✗', n: rv.round })} · ` : '' // first: the title is cut at its end
    title = cur
      ? `${verdict}${cur.session.id} · ${cur.host.name} · ${ws?.branch ?? ws?.dir}${port}`
      : w
        ? `${w.name} · ${t('tui.noChats')}`
        : t('tui.noSession')
    body =
      !cur
      || (!nodes.length
        && !cleared.hidden
        && cur.session.status !== 'working'
        && !from
        && !of
        && !by.length
        && !cur.session.remote) ? (
        <Duck line={t(cur ? 'chat.listening' : 'tui.noChatHere')} />
      ) : (
        <scrollbox
          ref={transcriptRef}
          key={cur?.key ?? ''}
          stickyScroll
          stickyStart="bottom"
          flexGrow={1}
          verticalScrollbarOptions={{ visible: false }}
          onMouseScroll={scrolled}
          {...links}
        >
          {from && (
            <text fg={C.dim}>↩ {t('handoff.from', { title: src?.title || from, agent: src?.agent ?? '?' })}</text>
          )}
          {of && (
            <text fg={C.dim}>
              ↩ {t(cur!.session.reviewOf ? 'check.reviews' : 'check.inspects', { title: ofS?.title || of })}
            </text>
          )}
          {by.length > 0 && (
            <text fg={C.dim}>
              ◆ {t('check.by')} {by.map((s) => checkTitle(s, cur!.session)).join(' · ')}
            </text>
          )}
          {cur?.session.remote && <RemoteLine url={cur.session.remote} />}
          {cleared.hidden > 0 && (
            <Click
              flexShrink={0}
              click={cleared.show}
            >
              <text
                fg={C.dim}
                wrapMode="none"
              >
                ▸ {tn('chat.earlier', cleared.hidden)}
              </text>
            </Click>
          )}
          {lane?.task && (
            <TaskBox
              lane={lane}
              width={mainW - 5}
            />
          )}
          {nodes.map((n, j) => (
            <Fragment key={n.e.seq}>
              {lane
                && cardsBefore(lane.cards, nodes, j).map((c, m) => (
                  <CardLine
                    key={`c${m}`}
                    c={c}
                    width={mainW - 5}
                    open={openLink}
                  />
                ))}
              <box
                key={n.e.seq}
                id={`ev-${n.e.seq}`}
                flexShrink={0}
              >
                {n.e.seq === briefSeq && !open && !(opened.k === cur?.key && opened.seqs.has(n.e.seq)) ? (
                  <Click click={() => toggleStep(n.e.seq)}>
                    <text
                      height={1}
                      wrapMode="none"
                      fg={C.dim}
                    >
                      ▸ {t('lane.brief')}
                    </text>
                  </Click>
                ) : (
                  <Entry
                    n={n}
                    pending={n.e === pending || n.e === quest || unsent.includes(n.e)}
                    open={open || (opened.k === cur?.key && opened.seqs.has(n.e.seq))}
                    syntax={syntax}
                    width={mainW - 5}
                    toggle={toggleStep}
                    live={
                      cur && (n.e.type === 'tool_call' || n.e.type === 'shell') ? outputOf(cur.key, n.e.id) : undefined
                    }
                    ask={n.e === lineCall ? cur?.session.asking : undefined}
                  />
                )}
                <Omitted
                  n={n}
                  dump={dump}
                />
              </box>
            </Fragment>
          ))}
          {lane
            && cardsBefore(lane.cards, nodes, nodes.length).map((c, m) => (
              <CardLine
                key={`c${m}`}
                c={c}
                width={mainW - 5}
                open={openLink}
              />
            ))}
          {lane?.pin.need && lane.pin.need.k !== 'ask' && (
            <text
              height={1}
              flexShrink={0}
              wrapMode="none"
              fg={C.accentText}
            >
              {cut(`▌${needText(lane.pin.need)}`, mainW - 14)}
              <span fg={C.dim}>
                {lane.pin.need.k === 'watch' || lane.pin.need.k === 'busy' ? '' : `  ^a ${t('lane.answer')}`}
              </span>
            </text>
          )}
          {cur?.session.status === 'working' && started && (
            <Working
              from={received.get(`${cur.key}#${started.seq}`) ?? Math.min(Date.now(), started.ts)}
              turn={started.turn}
              step={evs && nowStep(evs, state.pending.get(cur.key))}
              width={mainW - 5}
            />
          )}
        </scrollbox>
      )
    if (lane)
      body = (
        <box
          flexDirection="column"
          flexGrow={1}
        >
          <PinLine
            lane={lane}
            width={mainW - 4}
          />
          {body}
        </box>
      )
    // Under the transcript, as in agent CLIs: the composer between the frame's line (keys.ts footBorder) and its
    // bottom border, which carries the chat's model · effort │ context │ limits │ cost │ age (both light up while
    // typing). Slash commands overlay the transcript's bottom, so it does not jump.
    if (cur) {
      const typing = !pop && focus === 'composer'
      const cost = (state.events.get(cur.key) ?? []).reduce(
        (n, e) => n + (e.type === 'turn_end' ? (e.costUsd ?? 0) : 0),
        0,
      )
      const qq = questing ? quest.questions[qRef.current.i] : undefined,
        q = qRef.current
      // a question's head: its header chip, its text, then where it stands among them (✓ answered, ● this one, ○ to come)
      const steps =
        quest && quest.questions.length > 1
          ? quest.questions.map((_, j) => (j < q.i ? '✓' : j === q.i ? '●' : '○'))
          : []
      const qHead = qq && (
        <text
          height={1}
          flexShrink={0}
          wrapMode="none"
          fg={C.bright}
        >
          <QChip q={qq} />
          <b>{cut(qq.text, mainW - 6 - (qq.header ? qq.header.length + 3 : 0) - steps.length * 2 - 2)}</b>
          {qq.secret && q.other && <span fg={C.dim}>{`  ${t('q.secret')}`}</span>}
          {steps.length > 0 && '  '}
          {steps.map((x, j) => (
            <span
              key={j}
              fg={x === '✓' ? C.ok : x === '●' ? C.accent : C.dim}
            >{` ${x}`}</span>
          ))}
        </text>
      )
      const run = strip(asking || questing ? [] : runLines),
        hint = `  ${t('run.openKey')}`,
        aw = mainW - 4
      const todos = openTodos(cur.session) // the plan line above the prompt
      const pics = atts.get(cur.key) ?? [],
        picRows =
          (pics.length ? 1 : 0) + (lostHere.length ? 1 : 0) + (todos ? 1 : 0) + run.lines.length + (run.more ? 1 : 0) // and the running strip's, the lost and plan lines
      // rows left above the composer (its bottom border) less the notes under the list
      const slashMax = Math.max(0, Math.min(SLASH_MAX, lines - 5 - (inRows + 1 + picRows) - (slashErr ? 1 : 0)))
      segs = statusSegs(
        {
          model: model ?? cur.session.agent,
          effort: effort || undefined,
          windows: usage[uKey!]?.windows ?? [],
          createdAt: cur.session.createdAt,
          context: cur.session.context,
          cost,
          now: Date.now(),
          bg: cur.session.bg ?? 0,
          plan,
          todos: openTodos(cur.session),
        },
        mainW - 6,
      )
      // shell mode: its note in their place// `└─… ─┘`, right-aligned
      if (bang) segs = [{ text: cut(t('shell.mode'), mainW - 6), level: 'shell' }]
      typed = typing
      // The approval prompt in its place: the question, then the answers (the draft waits).
      composer = asking ? (
        <>
          <text
            height={1}
            flexShrink={0}
            wrapMode="none"
            fg={C.accentText}
          >
            {cut(
              thePlan === undefined
                ? asks({ agent: cur.session.agent, tool: pending.tool, input: pending.input })
                : t('ap.plan'),
              mainW - 4,
            )}
          </text>
          <text
            height={1}
            flexShrink={0}
            wrapMode="none"
          >
            <span fg={C.accent}>› </span>
            {(thePlan === undefined
              ? [
                  t('tui.ask.yes'),
                  t('tui.ask.always', { scope: scopeOf(pending) }),
                  t('tui.ask.no'),
                  ...(pending.always ? [t('tui.ask.never')] : []),
                ]
              : [t('ap.approve'), t('ap.deny'), t('ap.handoff')]
            ).map((x, i) => (
              <span
                key={i}
                fg={i === pick ? C.text : C.dim}
                bg={i === pick ? C.selBg : undefined}
              >{` ${i + 1} ${x} `}</span>
            ))}
          </text>
        </>
      ) : qq && q.other ? (
        <>
          {qHead}
          <box
            flexDirection="row"
            height={1}
            flexShrink={0}
          >
            <text
              fg={C.accent}
              flexShrink={0}
            >
              {'› '}
            </text>
            <input
              focused={!pop}
              value={q.typed}
              onInput={(v: string) => q.other && !q.done && setQ({ typed: v })}
              onSubmit={otherAnswer}
              placeholder={t('q.otherPlaceholder')}
              flexGrow={1}
            />
          </box>
        </>
      ) : qq ? (
        <>
          {qHead}
          {[...qq.options, ...(qq.custom ? [{ label: t('q.other'), description: t('q.otherHint') }] : [])].map(
            (o, j) => {
              const on = j === q.pick,
                mark = qq.multi && j < qq.options.length ? (q.sel.includes(j) ? '☑' : '☐') : `${j + 1}`,
                room = mainW - 8 - o.label.length
              return (
                <text
                  key={j}
                  height={1}
                  flexShrink={0}
                  wrapMode="none"
                >
                  <span fg={C.accent}>{on ? '› ' : '  '}</span>
                  <span fg={mark === '☑' ? C.accent : C.dim}>{mark} </span>
                  <span
                    fg={on ? C.bright : C.text}
                    bg={on ? C.selBg : undefined}
                  >
                    {on ? <b>{` ${o.label} `}</b> : o.label}
                  </span>
                  {o.description && room > 3 && <span fg={C.dim}>{cut(`  ${o.description}`, room)}</span>}
                </text>
              )
            },
          )}
        </>
      ) : (
        <>
          {run.lines.map((x, i) => (
            <Click
              key={i}
              click={() => openRun(x)}
            >
              <text
                height={1}
                flexShrink={0}
                wrapMode="none"
              >
                <span fg={x.kind === 'script' ? C.ok : C.dim}>{x.text.slice(0, 2)}</span>
                <span fg={C.text}>{cut(x.text.slice(2), aw - 2 - (i ? 0 : hint.length))}</span>
                {!i && <span fg={C.dim}>{hint}</span>}
              </text>
            </Click>
          ))}
          {run.more > 0 && (
            <Click click={() => openRun(runLines[3])}>
              <text
                height={1}
                flexShrink={0}
                wrapMode="none"
                fg={C.dim}
              >
                {'  '}
                {t('run.more', { n: run.more })}
              </text>
            </Click>
          )}
          {lostHere.length > 0 && (
            <text
              height={1}
              flexShrink={0}
              wrapMode="none"
              fg={C.warn}
            >
              {cut(`⚠ ${t('lost.notice')}`, aw - 30)}
              <span fg={C.dim}>{`  M-c ${t('lost.copy')} · M-x ${t('lost.dismiss')}`}</span>
            </text>
          )}
          {pics.length > 0 && (
            <text
              height={1}
              flexShrink={0}
              wrapMode="none"
              fg={C.text}
            >
              {pics.map((x) => t('attach.chip', { tag: tag(x.n), ext: imgExt(x.mime), size: kb(x.bytes) })).join('  ')}
              <span fg={C.dim}>
                {'  '}
                {t('attach.tuiHint')}
              </span>
            </text>
          )}
          {todos && (
            <PlanLine
              items={todos}
              width={aw}
            />
          )}
          <box
            flexDirection="row"
            height={inRows}
            flexShrink={0}
          >
            <text
              fg={bang ? C.shell : plan ? C.plan : typing ? C.accent : C.dim}
              flexShrink={0}
            >
              {bang ? '! ' : asksHuman(cur.session) ? '? ' : plan ? '◇ ' : '› '}
            </text>
            <textarea
              key={cur.key}
              ref={inputRef}
              focused={typing}
              initialValue={unbang(drafts.current.get(cur.key) ?? '')}
              onContentChange={onText}
              onCursorChange={reslash}
              onSubmit={submit}
              flexGrow={1}
              wrapMode="char"
              keyBindings={COMPOSER_KEYS}
              placeholder={
                bang
                  ? t('tui.shellPlaceholder')
                  : asksHuman(cur.session)
                    ? t('factory.answerPrompt')
                    : typing
                      ? t(plan ? 'tui.planPlaceholder' : 'tui.messagePlaceholder', { agent: cur.session.agent })
                      : t('tui.composeHint')
              }
              placeholderColor={C.dim}
              textColor={C.text}
              focusedTextColor={C.text}
            />
          </box>
        </>
      )
      slash = slashList.length > 0 && (
        <box
          position="absolute"
          left={2}
          right={2}
          bottom={inRows + 2 + picRows}
          zIndex={5}
          backgroundColor={C.bg}
          flexDirection="column"
        >
          {slashRows(slashMax, mainW - 4)}
        </box>
      )
    }
    if (at) tabbed = true
  } else if (view === 'ws') {
    title = w ? `${w.name} · ${at.h.name} · ${w.branch ?? w.dir}${port}` : t('tui.trust', { name: at.p.name })
    body = w ? (
      <scrollbox
        ref={mainRef}
        key={wsCur}
        flexGrow={1}
      >
        <WsInfo
          h={at.h}
          w={w}
          st={st}
          busy={gitBusy?.for === statusKey ? gitBusy.op : undefined}
        />
      </scrollbox>
    ) : (
      <Trust
        p={at.p}
        v={trustV}
      />
    )
  } else if (view === 'changes') {
    // The file list on the left, every file's diff under its header on the right (as Claude's changes view).
    title = changesNote
    tabbed = true
    const inner = mainW - 4,
      lw = Math.min(44, Math.max(20, Math.floor(inner / 3))),
      rows = Math.max(1, lines - lift - 4)
    const list: ({ i: number; depth: number } | { dir: string; name: string; depth: number })[] = !files
      ? []
      : asTree
        ? changeTree(files).map((r) =>
            r.kind === 'dir' ? { dir: r.path, name: r.name, depth: r.depth } : { i: r.i, depth: r.depth },
          )
        : order.map((i) => ({ i, depth: 0 }))
    const selRow = list.findIndex((r) => 'i' in r && r.i === fileIdx),
      from = windowStart(Math.max(0, selRow), list.length, rows)
    const onList = focus === 'changes'
    body = !files ? (
      <text fg={C.dim}>{w ? '…' : t('diff.noChanges')}</text>
    ) : !files.length ? (
      <text fg={C.dim}>{t('diff.noChanges')}</text>
    ) : (
      <box
        flexDirection="row"
        flexGrow={1}
      >
        <box
          flexDirection="column"
          width={lw}
          flexShrink={0}
          border={['right']}
          borderColor={C.dim}
          paddingRight={1}
        >
          {list.slice(from, from + rows).map((r) =>
            'dir' in r ? (
              <text
                key={`d${r.dir}`}
                height={1}
                flexShrink={0}
                wrapMode="none"
                fg={C.dim}
              >
                {cut(`${'  '.repeat(r.depth)}${r.name}/`, lw - 2)}
              </text>
            ) : (
              <Click
                key={r.i}
                click={() => (focusOn('changes'), setFilePath(files[r.i]!.path))}
                backgroundColor={r.i === fileIdx ? (onList ? C.selBg : undefined) : undefined}
              >
                <FileLine
                  f={files[r.i]!}
                  width={lw - 2}
                  indent={'  '.repeat(r.depth)}
                  dir={!asTree}
                  sel={r.i === fileIdx}
                />
              </Click>
            ),
          )}
        </box>
        <scrollbox
          ref={mainRef}
          key={diffKey}
          flexGrow={1}
          paddingLeft={1}
        >
          {order.map((i) => {
            const f = files[i]!,
              open = !fold.has(f.path)
            return (
              <box
                key={f.path}
                id={`cf-${f.path}`}
                flexDirection="column"
                flexShrink={0}
              >
                <Click
                  click={() => (focusOn('changes'), setFilePath(f.path), toggleFold(f.path))}
                  backgroundColor={i === fileIdx ? C.selBg : undefined}
                >
                  <text
                    fg={C.dim}
                    flexShrink={0}
                    wrapMode="none"
                  >
                    {open ? '▾ ' : '▸ '}
                  </text>
                  <FileLine
                    f={f}
                    width={inner - lw - 3}
                    dir
                    sel={i === fileIdx}
                  />
                </Click>
                {open
                  && (f.hunks ? (
                    <diff
                      diff={f.patch}
                      view="unified"
                      showLineNumbers
                      filetype={pathToFiletype(f.path)}
                      syntaxStyle={syntax}
                      fg={C.text}
                      lineNumberFg={C.dim}
                      addedSignColor={C.ok}
                      removedSignColor={C.dim}
                      addedBg={C.diffAdd}
                      removedBg={C.diffDel}
                    />
                  ) : (
                    <text
                      fg={C.dim}
                      wrapMode="none"
                    >
                      {'  '}
                      {fileNote(f)}
                    </text>
                  ))}
                <text
                  height={1}
                  flexShrink={0}
                >
                  {' '}
                </text>
              </box>
            )
          })}
        </scrollbox>
      </box>
    )
  } else {
    // The scripts' list (a third of the rows at most), then the picked one's log.
    const log = scriptName && logs[scriptName]
    title = `${t('tui.scripts', { name: w?.name ?? at.p.name })}${port}${scriptName ? ` · ${(scriptIdx && list?.[scriptIdx - 1]?.title) || scriptName}` : ''}`
    tabbed = true
    const sel = String(scriptIdx),
      max = Math.max(1, Math.floor((lines - lift - 4) / 3))
    const from = windowStart(
      Math.max(
        0,
        scriptRows.findIndex((r) => r.id === sel),
      ),
      scriptRows.length,
      max,
    )
    body = (
      <>
        {scriptRows.slice(from, from + max).map((r) =>
          r.id === undefined ? (
            r.node(false, focus === 'scripts')
          ) : (
            <Click
              key={r.id}
              flexDirection="column"
              click={() => pickScript(r.id!)}
            >
              {r.node(r.id === sel, focus === 'scripts')}
            </Click>
          ),
        )}
        <text
          height={1}
          flexShrink={0}
          wrapMode="none"
          fg={C.dim}
        >
          {'─'.repeat(Math.max(0, mainW - 4))}
        </text>
        <scrollbox
          ref={mainRef}
          key={`${scriptsKey}-${scriptIdx}`}
          stickyScroll
          stickyStart="bottom"
          flexGrow={1}
        >
          <text fg={log ? C.text : C.dim}>{log || t('panel.noOutput')}</text>
        </scrollbox>
      </>
    )
  }
  const mainOn = focus !== 'ws'
  const line = (lineRef.current = mainOn ? C.accent : C.dim)
  const glow = bang ? C.shell : plan ? C.plan : C.accent // the composer's frame while typing
  const foot = footBorder(
    pct === undefined || view !== 'chats' ? '' : pct ? `${pct}%` : t('tui.scrollTop'),
    below && view === 'chats' ? t('tui.newBelow', { n: below }) : '',
    mainW,
  )
  const head = mainOn ? '» ' : '',
    info = title
  title = `${head}${title}`

  // Popup.
  const popRows = (text: string) =>
    3 + text.split('\n').reduce((n, l) => n + Math.ceil(width(l) / Math.max(1, Math.min(cols - 4, 72) - 2)), 0) // a 72-wide confirm's, by line
  let popup: ReactNode = null
  let keysHint: string | null = null
  const popName = (p: Pop): string => {
    if (p.k !== 'menu')
      return p.k === 'rename'
        ? p.text
        : p.k === 'tasks'
          ? t('tasks.title')
          : p.k === 'form'
            ? t(p.kind === 'new' ? 'tui.newSession' : 'tui.importSession')
            : p.k === 'choose' && p.title
              ? p.title
              : t('tui.confirm')
    if (p.title) return p.title
    const tg = p.kind === 'models' ? modelTarget(p.back) : undefined
    return p.kind === 'help'
      ? t('tui.helpTitle', { panel: ctx === 'chats' ? t('tui.chatView') : t(`tui.p.${ctx}`) })
      : p.kind === 'models'
        ? `${t('models.model')} · ${tg ? `${tg.slot.agent} · ${slotLabel(tg.host, tg.slot, tg.project)}` : ''}`
        : p.kind === 'add'
          ? t('modal.addProject')
          : p.kind === 'palette'
            ? t('tui.paletteTitle')
            : p.kind === 'checks'
              ? `${t('pr.checks')} · #${prView?.n}`
              : p.kind === 'host'
                ? t('tui.hostTitle', { host: p.host! })
                : p.kind === 'usage' && cur
                  ? t('tui.usageTitle', { agent: cur.session.agent, host: cur.host.name })
                  : p.kind === 'findings'
                    ? t('review.findingsTitle')
                    : p.kind === 'todos'
                      ? `${t('todos.title')}${cur?.session.todos?.length ? ` ${todoCount(cur.session.todos).done}/${cur.session.todos.length}` : ''}`
                      : p.kind === 'trust'
                        ? t('tui.trust', { name: findProject(p.host!, p.project!)?.name ?? '' })
                        : p.kind === 'tickets'
                          ? t('tui.ticketsTitle')
                          : p.kind === 'factory'
                            ? t('factory.title')
                            : p.kind === 'labs'
                              ? t('labs.title')
                              : p.kind === 'devices'
                                ? t('settings.page.devices')
                                : p.kind === 'turns'
                                  ? t(
                                      p.how === 'review'
                                        ? 'review.turn'
                                        : p.how === 'reset'
                                          ? 'fork.reset'
                                          : p.how === 'workspace'
                                            ? 'fork.workspace'
                                            : 'fork.tab',
                                    )
                                  : t('tui.k.log')
  }
  // A nested popup's title: its path, "palette › host · local" (Popup cuts it from the left).
  const trail = (p: Pop | undefined): string =>
    p ? `${trail(parentOf(p))}${p.k === 'menu' && p.kind === 'palette' ? t('tui.palette') : popName(p)} › ` : ''
  const popTitle = (p: Pop) => trail(parentOf(p)) + popName(p)
  if (pop?.k === 'menu') {
    const items = menuItems(pop)
    const h = Math.min(lines - 2, Math.max(items.length, 1) + 4)
    const title = popTitle(pop)
    keysHint =
      pop.kind === 'views'
        ? t('view.keysHint')
        : pop.kind === 'add'
          ? t('tui.addKeys')
          : pop.kind === 'help'
            ? t('tui.helpKeys')
            : pop.kind === 'tickets'
              ? t('tui.ticketKeys')
              : t('tui.menuKeys')
    popup = (
      <Popup
        title={title}
        cols={cols}
        rows={lines}
        height={h}
        width={pop.kind === 'log' || pop.kind === 'factory' ? 100 : 72}
        hint={keysHint}
      >
        <MenuList
          q={pop.q}
          items={items}
          idx={selAt(pop, items)}
          height={h - 4}
          prompt={pop.kind === 'add' ? `${pop.host}:` : '/'}
          pick={(idx) => (setPop({ ...pop, idx, sel: items[idx]?.id }), press('return'))}
        />
      </Popup>
    )
  } else if (pop?.k === 'tasks' && cur) {
    const n = details.length,
      from = windowStart(pop.idx, n, 8),
      now = Date.now(),
      width = Math.max(1, Math.min(cols - 4, 100)),
      h = Math.min(lines - 2, Math.max(1, Math.min(8, n)) + (task ? 21 + +!!task.command : 0) + 3)
    const fg = { running: C.dim, completed: C.ok, failed: C.err, stopped: C.dim } as const
    const text = task && taskOut?.for === taskKey ? lastLines(taskOut.text) : ''
    keysHint = t('tui.tasksKeys')
    popup = (
      <Popup
        title={popTitle(pop)}
        cols={cols}
        rows={lines}
        height={h}
        width={width}
        hint={keysHint}
      >
        {!n && <text fg={C.dim}>{t('tasks.none')}</text>}
        {details
          .slice(from)
          .slice(0, 8)
          .map(({ id, task: x, line }, i) => {
            const idx = from + i,
              on = idx === pop.idx,
              who = x?.name ?? x?.agentType,
              lead = who ? cut(`${who} · `, Math.floor((width - 35) / 2)) : ''
            return (
              <Click
                key={id}
                click={() => setPop({ ...pop, idx })}
              >
                <text
                  height={1}
                  flexShrink={0}
                  wrapMode="none"
                  bg={on ? C.selBg : undefined}
                >
                  {x ? (
                    <>
                      <span fg={fg[x.status]}>
                        {x.status === 'running' ? '⧗' : x.status === 'completed' ? '✓' : '✕'}{' '}
                      </span>
                      <span fg={C.dim}>{t(`tasks.${x.kind}`).padEnd(7)}</span>
                      {lead && <span fg={C.text}>{lead}</span>}
                      <span fg={C.text}>
                        {cut(x.description, width - 35 - lead.length).padEnd(width - 34 - lead.length)}
                      </span>
                      <span fg={C.dim}>
                        {taskAge(x, now).padStart(8)}
                        {'  '}
                        {t(`tasks.${x.status}`)}
                      </span>
                    </>
                  ) : (
                    line && (
                      <>
                        {/* an agent in the turn (its step, no output to show) or a script (enter: its log) */}
                        <span fg={line.kind === 'script' ? C.ok : C.dim}>{line.text.slice(0, 2)}</span>
                        <span fg={C.dim}>{t(line.kind === 'script' ? 'tasks.script' : 'tasks.agent').padEnd(7)}</span>
                        <span fg={C.text}>{cut(line.text.slice(2), width - 35).padEnd(width - 34)}</span>
                        <span fg={C.dim}>
                          {''.padStart(8)}
                          {'  '}
                          {t('tasks.running')}
                        </span>
                      </>
                    )
                  )}
                </text>
              </Click>
            )
          })}
        {task && (
          <text
            height={1}
            flexShrink={0}
            wrapMode="none"
            fg={C.selBg}
          >
            {'─'.repeat(Math.max(0, width - 2))}
          </text>
        )}
        {task?.command && (
          <text
            height={1}
            flexShrink={0}
            wrapMode="none"
            fg={C.dim}
          >
            {cut(`$ ${task.command.replace(/\s+/g, ' ')}`, width - 2)}
          </text>
        )}
        {task && (
          <text
            fg={text ? C.text : C.dim}
            wrapMode="none"
          >
            {text || t('panel.noOutput')}
          </text>
        )}
      </Popup>
    )
  } else if (pop?.k === 'rename') {
    popup = (
      <Popup
        title={popTitle(pop)}
        cols={cols}
        rows={lines}
        height={4}
        width={72}
        hint={t('tui.renameKeys')}
      >
        <input
          focused
          value={pop.q}
          onInput={(v: string) => setPop((m) => (m?.k === 'rename' ? { ...m, q: v } : m))}
        />
      </Popup>
    )
  } else if (pop?.k === 'choose' && scrolls(pop)) {
    const a = pop.ask,
      d = pop.dispute,
      v = pop.verdict
    popup = (
      <Popup
        title={popTitle(pop)}
        cols={cols}
        rows={lines}
        height={lines - 2}
        width={pop.lane ? cols : 100}
        hint={pop.hint ?? t('tui.confirmKeys')}
      >
        <text
          fg={C.warn}
          flexShrink={0}
        >
          {pop.text}
        </text>
        {pop.doc !== undefined && !pop.card && (
          <text
            fg={C.dim}
            flexShrink={0}
          >
            {pop.note ?? t('factory.doc')}
          </text>
        )}
        <scrollbox
          ref={docRef}
          flexGrow={1}
        >
          {pop.lane ? (
            laneLines(pop.lane, Math.min(cols - 4, pop.lane ? cols : 100) - 2).map((l, j) => (
              <text
                key={j}
                wrapMode="none"
              >
                {l.map(([x, tone], n) => (
                  <span
                    key={n}
                    fg={C[tone ?? 'text']}
                  >
                    {x}
                  </span>
                ))}
              </text>
            ))
          ) : (
            <>
              {a && (
                <LineQuestion
                  to={a.to}
                  question={a.question}
                  options={a.options}
                  unanswered={a.unanswered}
                  product={a.product}
                  live
                />
              )}
              {d && (
                <Dispute
                  criterion={d.criterion}
                  text={d.text}
                  why={d.why}
                  evidence={d.evidence}
                  live
                />
              )}
              {v && (
                <Verdict
                  criteria={v.criteria}
                  notes={v.notes}
                  by={pop.verdictBy}
                />
              )}
              {pop.doc !== undefined
                && (pop.card ? (
                  <AskBlock
                    head={pop.card}
                    live
                  >
                    {(pop.note ?? t('factory.doc')) ? <text fg={C.warn}>{pop.note ?? t('factory.doc')}</text> : null}
                    <markdown
                      content={pop.doc}
                      syntaxStyle={syntax}
                      fg={C.text}
                    />
                  </AskBlock>
                ) : (
                  <markdown
                    content={pop.doc}
                    syntaxStyle={syntax}
                    fg={C.text}
                  />
                ))}
            </>
          )}
        </scrollbox>
      </Popup>
    )
  } else if (pop?.k === 'choose') {
    // the question's block: its margin and header, then its label and text wrapped inside its rule (width − 2), by line
    const a = pop.ask,
      qw = Math.max(1, Math.min(cols - 4, 72) - 4)
    const rowsOf = (s: string) => s.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(width(l) / qw)), 0)
    popup = (
      <Popup
        title={popTitle(pop)}
        cols={cols}
        rows={lines}
        height={
          popRows(pop.text)
          + (a
            ? 2
              + rowsOf(t('factory.question'))
              + rowsOf(a.question)
              + (a.options ?? []).reduce((n, o, k) => n + rowsOf(optionLine(o, k)), 0)
            : 0)
        }
        width={72}
        hint={pop.hint ?? t('tui.confirmKeys')}
      >
        <text fg={pop.hint ? C.warn : C.err}>{pop.text}</text>
        {a && (
          <LineQuestion
            to={a.to}
            question={a.question}
            options={a.options}
            unanswered={a.unanswered}
            product={a.product}
            live
          />
        )}
      </Popup>
    )
  } else if (pop?.k === 'approve' && apReq) {
    const more = pendList().length - 1
    keysHint = fit(
      [
        `y ${t('tui.ap.allow')}`,
        `a ${t('tui.ap.always', { scope: cut(scopeOf(apReq), Math.max(6, cols - 66)) /* the other keys take ~66 */ })}`,
        `n ${t('tui.ap.deny')}`,
        ...(apReq.always ? [`N ${t('tui.ap.never')}`] : []),
        ...(more > 0 ? [`! ${t('tui.ap.next', { n: more })}`] : []),
        `enter ${t('tui.ap.open')}`,
      ],
      cols - 2,
      `esc ${t('tui.ap.back')}`,
    )
  } else if (pop?.k === 'form') {
    const fields = formFields(pop)
    const menu =
      formPrompt(pop) && slashList.length ? Math.min(SLASH_MAX, slashList.length) + 1 + (slashErr ? 1 : 0) : 0
    keysHint = formPrompt(pop)
      ? t(pop.ws ? 'tui.formPromptKeysNew' : 'tui.formPromptKeys')
      : pop.ws
        ? t('tui.formKeysNew')
        : t('tui.formKeys')
    popup = (
      <Popup
        title={popTitle(pop)}
        cols={cols}
        rows={lines}
        height={fields.reduce((n, f) => n + (f.rows ?? 1), 0) + menu + 3}
        hint={keysHint}
      >
        <Form
          fields={fields}
          values={pop.values}
          focus={pop.focus}
          width={Math.min(cols - 4, 100) - 2}
          onInput={(k, v) => setPop((m) => (m?.k === 'form' ? { ...m, values: { ...m.values, [k]: v } } : m))}
          onSubmit={(k, v) => run(submitForm(pop, { ...pop.values, [k]: v }))}
          pick={(focus) => {
            setPop({ ...pop, focus })
            // a button's enter (no chat, the model menu); a choice's would send the form
            if (fields[focus]!.key === 'skip' || fields[focus]!.shown !== undefined) press('return')
          }}
        />
        {menu > 0 && (
          <box
            flexDirection="column"
            flexShrink={0}
          >
            {slashRows(SLASH_MAX, Math.min(cols - 4, 100) - 2)}
          </box>
        )}
      </Popup>
    )
  }

  // Approval line over the status line: the chat on screen under the workspaces panel (enter answers it), else the
  // first chat waiting, the selected one too when the main view shows something else; the open chat's own is its prompt.
  const here = !asking && !questing && view === 'chats' && !!(pending || quest) && !!cur
  const other = here ? cur : waiting[0]
  const otherAsk = other && pendingApproval(other.key),
    otherQ = other && !otherAsk ? pendingQuestion(other.key) : undefined
  const askLine = other
    ? asks({
        agent: other.session.agent,
        tool: otherAsk?.tool ?? '',
        input: otherAsk?.input,
        text: otherQ?.questions[0]?.text.split('\n')[0],
        chat: other.session.title || other.session.id,
        more: waiting.length - 1,
        here,
        key: focus === 'composer' ? 'M-!' : '!',
      })
    : ''
  // Status line: the notice, then the focused context's keys (in command mode, its verbs), cut to fit.
  const note = noticeShown(state.notices)
  const left = note.n ? `${label(note.n)}${note.more ? ` +${note.more}` : ''}` : ''
  const shown = (b: Binding) => b.footer && live(b)
  // An open popup's keys are in its frame; the approval's (no popup) here.
  const keys =
    pop && pop.k !== 'approve'
      ? ''
      : (keysHint
        ?? (filter?.typing
          ? t('tui.filterKeys')
          : asking
            ? t(thePlan !== undefined ? 'tui.planKeys' : pending?.always ? 'tui.promptKeysNever' : 'tui.promptKeys')
            : questing
              ? t(
                  qRef.current.other
                    ? 'q.otherKeys'
                    : quest.questions[qRef.current.i]?.multi
                      ? 'q.multiKeys'
                      : 'q.keys',
                )
              : focus === 'composer' && slashList.length
                ? t('tui.slashKeys')
                : fit(
                    [
                      ...KEYS.filter((b) => b.ctx.includes(ctx) && shown(b)),
                      ...KEYS.filter((b) => !!also && !b.ctx.includes(ctx) && b.ctx.includes(also) && shown(b)),
                    ].map((b) => `${keyText(b)} ${t(b.label)}`),
                    cols - width(left) - 3,
                    `? ${t('tui.k.help')}`,
                  )))

  // A panel filter is typed on the status line.
  const filterLine =
    filter?.typing && !pop ? (
      <box
        flexDirection="row"
        height={1}
        flexShrink={0}
      >
        <text
          fg={C.accentText}
          flexShrink={0}
        >{`${t('tui.filterTitle', { panel: t(`tui.p.${filter.side}`) })} / `}</text>
        <input
          focused
          value={filter.q}
          onInput={onFilter}
          onSubmit={() => setFilter({ ...filter, typing: false })}
          placeholder={t('tui.filterPlaceholder')}
          flexGrow={1}
        />
      </box>
    ) : null

  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
    >
      <box
        flexDirection="row"
        flexGrow={1}
      >
        <box
          flexDirection="column"
          width={sideW}
          flexShrink={0}
        >
          <Panel
            title={t('tui.p.ws') + filterNote}
            focused={focus === 'ws'}
            height={Math.max(3, lines - lift - 1)}
            width={sideW}
            rows={wsList}
            sel={wsCur}
            pick={pickRow}
            note={shortVer(VERSION)}
          />
        </box>
        {/* keyed apart: a box reused across the two keeps the other's paddingX */}
        {tabbed && at ? (
          <box
            key="tabbed"
            flexGrow={1}
            flexDirection="column"
          >
            <Tabs
              h={at.h}
              keys={chats}
              open={view === 'chats' ? cur?.key : undefined}
              width={mainW}
              head={head}
              info={info}
              focused={mainOn}
              pick={(k) => popRef.current || tabTo(k)}
              add={() => popRef.current || openForm('new')}
              extra={extra}
            />
            <box
              ref={frameRef}
              border={['left', 'right']}
              borderColor={line}
              flexGrow={1}
              flexDirection="column"
              paddingX={1}
              onMouseDown={onEdge}
              onMouseDrag={onEdge}
            >
              <text
                height={1}
                flexShrink={0}
              >
                {' '}
              </text>
              {body}
            </box>
            <box
              flexDirection="row"
              height={1}
              flexShrink={0}
            >
              <text
                fg={line}
                flexShrink={0}
                wrapMode="none"
              >
                {composer ? '├' : '└'}
                <span fg={typed ? glow : line}>{'─'.repeat(foot.fill)}</span>
                {foot.pos && (
                  <span fg={C.dim}>
                    {' '}
                    {foot.pos}
                    {foot.marker ? ' ·' : ' '}
                  </span>
                )}
              </text>
              {foot.marker && (
                <Click click={toBottom}>
                  <text
                    fg={C.text}
                    wrapMode="none"
                  >
                    {' '}
                    {foot.marker}{' '}
                  </text>
                </Click>
              )}
              <text
                fg={line}
                flexShrink={0}
                wrapMode="none"
              >
                ─{composer ? '┤' : '┘'}
              </text>
            </box>
            {composer && (
              <box
                border={['left', 'right']}
                borderColor={line}
                flexShrink={0}
                flexDirection="column"
                paddingX={1}
              >
                {composer}
              </box>
            )}
            {composer && (
              <text
                fg={line}
                height={1}
                flexShrink={0}
                wrapMode="none"
              >
                └
                <span fg={typed ? glow : line}>
                  {'─'.repeat(Math.max(1, mainW - 5 - width(segs.map((x) => x.text).join(SEP))))}
                </span>{' '}
                {segs.flatMap((x, i) => [
                  ...(i
                    ? [
                        <span
                          key={`s${i}`}
                          fg={C.dim}
                        >
                          {SEP}
                        </span>,
                      ]
                    : []),
                  <span
                    key={i}
                    fg={
                      x.level === 'err'
                        ? C.err
                        : x.level === 'warn'
                          ? C.warn
                          : x.level === 'shell'
                            ? C.shell
                            : x.level === 'plan'
                              ? C.plan
                              : x.level === 'accent'
                                ? C.accent
                                : C.dim
                    }
                  >
                    {x.text}
                  </span>,
                ])}{' '}
                <span fg={typed ? glow : line}>─</span>┘
              </text>
            )}
            {slash}
          </box>
        ) : (
          <box
            key="titled"
            border
            borderColor={mainOn ? C.accent : C.dim}
            title={cut(title, mainW - 4)}
            titleColor={mainOn ? C.accentText : C.text}
            flexGrow={1}
            flexDirection="column"
            paddingX={1}
          >
            {body}
          </box>
        )}
      </box>
      {apRow && apReq ? (
        <>
          <text
            height={1}
            flexShrink={0}
            wrapMode="none"
          >
            <span
              fg={C.bg}
              bg={C.accent}
            >
              {cut(
                ` ${MARK_LOOK.input.glyph} ${apRow.session.title || apRow.session.id} · ${question({ agent: apRow.session.agent, tool: apReq.tool, input: apReq.input })} `,
                cols,
              )}
            </span>
          </text>
          {apMore && (
            <text
              height={1}
              flexShrink={0}
              wrapMode="none"
              fg={C.text}
            >
              {cut(`   ${apMore}`, cols)}
            </text>
          )}
        </>
      ) : askLine ? (
        <text
          fg={C.accentText}
          bg={C.selBg}
          height={1}
          flexShrink={0}
          wrapMode="none"
        >
          {cut(askLine, cols)}
        </text>
      ) : null}
      {filterLine ?? (
        <text
          height={1}
          flexShrink={0}
          wrapMode="none"
        >
          <span fg={note.n?.level === 'error' ? C.err : note.n?.level === 'ok' ? C.ok : C.text}>{cut(left, cols)}</span>
          <span fg={C.dim}>{left ? cut(keys && ` │ ${keys}`, cols - width(left)) : cut(keys, cols)}</span>
        </text>
      )}
      {popup}
    </box>
  )
}

// POSIX order: LC_ALL, then LC_MESSAGES, then LANG; DUCKDOCK_LANG overrides.
const env = process.env
setLang(langOf(env.DUCKDOCK_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG))
let client: Client, tickets: Tickets
if (process.env.DUCKDOCK_MOCK) {
  const mock = await import('../client/mock.ts')
  mock.mockLimits.speed = Number(process.env.DUCKDOCK_MOCK_SPEED) || 1
  ;[client, tickets] = [mock.createMockClient(), mock.mockTickets()]
} else {
  client = (await import('../client/conn.ts')).createClient(
    ['local', ...(await import('../client/hosts.ts')).readHosts()],
    { read: () => readTrackers() },
  )
  tickets = createTickets(() => readTrackers())
  watchLoadout(() => (tickets.clear(), client.trackersChanged?.()), TRACKERS) // as serve: the hosts follow trackers.json
}
const rpc = client.call.bind(client)
client.call = ((host, m, p) => {
  const x = rpc(host, m, p)
  x.then(
    () => logActivity(`${host} ${m}`),
    (e) => logActivity(`${host} ${m} ✕ ${e?.message ?? e}`),
  )
  return x
}) as Client['call']
client.on((u) => u.type === 'hosts' && remotePanel.follow(client.hosts(), logActivity))
client.on(
  (u) =>
    u.type === 'scriptExit'
    && logActivity(`${u.host} ${u.workspace} ${u.name} ${t('script.exit', { code: String(u.code) })}`),
)
// Seen marks and composer drafts: shared with other TUIs and the app through state.db (mock: a fresh one per run),
// committed shortly after a change and on any exit (the destroy listener below).
const stateDb = openState(),
  shared = synced(stateDb, logActivity)
const savedDrafts = shared.drafts
connect(client, shared.seen)
stateDb.watch(shared.remote)
if (stateDb.readonly) notify(`✕ ${t('tui.stateNewer')}`)
const lastStore = process.env.DUCKDOCK_MOCK ? { load: () => undefined, save() {} } : lastFile()
function flushState() {
  flushSeen()
  shared.exit()
}
// Mouse on: the wheel scrolls the scrollbox under the pointer; a drag selects (OpenTUI's own selection, since
// the terminal's is taken) and is copied via OSC 52, which also reaches the local clipboard over ssh. Clicks do
// not move focus: the app owns it. Hold the terminal's bypass modifier (shift, ⌥ in iTerm) for native selection.
// xterm's title stack (Terminal.app, iTerm2; ignored elsewhere): the TUI's title is undone on exit.
const PUSH_TITLE = '\x1b[22;0t',
  POP_TITLE = '\x1b[23;0t'
process.stdout.write(PUSH_TITLE)
process.on('exit', () => process.stdout.write(POP_TITLE))
const renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: true, autoFocus: false })
watchdog()
// Locally the system clipboard first (OSC 52 "succeeds" in terminals that drop it, Terminal.app); over ssh only
// OSC 52 reaches the user's machine.
function copyOut(s: string) {
  const osc = () => renderer.copyToClipboardOSC52(s) || Promise.reject(new Error('OSC 52'))
  ;(process.env.SSH_CONNECTION || process.env.SSH_TTY ? Promise.resolve().then(osc) : copyText(s).catch(osc)).then(
    () => notify(tn('tui.copiedN', [...s].length)),
    (e) => notify(`✕ ${t('tui.copyFailed', { error: e?.message ?? String(e) })}`),
  )
}
renderer.on(
  'selection',
  (sel: { getSelectedText(): string }) => void (sel.getSelectedText() && copyOut(sel.getSelectedText())),
)
// A crash takes the renderer down first, so the terminal is usable and the error readable; then exit 1.
let fatal: unknown
function die(e: unknown) {
  if (fatal) return
  fatal = e ?? new Error('crash')
  // Written on exit: until then the screen is OpenTUI's (its teardown leaves the alternate screen late).
  process.on('exit', () =>
    process.stderr.write(`${fatal instanceof Error ? (fatal.stack ?? fatal.message) : String(fatal)}\n`),
  )
  try {
    flushState()
    renderer.destroy()
  } catch {}
  void endLogins().finally(() => process.exit(1))
}
process.on('uncaughtException', die)
process.on('unhandledRejection', die)
// OpenTUI only destroys itself on SIGHUP/SIGTERM; host connections would keep an orphan TUI alive.
// After its teardown (closed), which clears the title, so the exit listener can pop the one from before. A login
// in progress is ended first: its browser and profile would outlive the TUI.
renderer.on(
  'destroy',
  () => void (flushState(), fatal || renderer.closed.finally(() => endLogins()).finally(() => process.exit(0))),
) // die prints and exits itself
class Guard extends Component<{ children: ReactNode }> {
  override componentDidCatch(e: unknown) {
    die(e)
  }
  static getDerivedStateFromError() {
    return {}
  }
  override render() {
    return fatal ? null : this.props.children
  }
}
createRoot(renderer).render(
  <Guard>
    <App client={client} />
  </Guard>,
)

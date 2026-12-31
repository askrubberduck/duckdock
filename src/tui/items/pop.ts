import { gateClaude, gateHead, type Slot } from '../../client/agents/models.ts'
import type { BoardFilter } from '../../client/board/board.ts'
import type { Handoff } from '../../client/chat/handoff.ts'
import type { Dialogue } from '../../client/factory/talk.ts'
import { unlessBusy } from '../../client/force.ts'
import type { ChatPlace, Key, selectedRow } from '../../client/store.ts'
import {
  type AgentConfig,
  type AgentKind,
  type AutomationId,
  type FactoryItem,
  type ForgeKind,
  type GateConfig,
  type GroupId,
  type PostId,
  type ProjectId,
  type Result,
  type WorkspaceId,
  type WaitOf,
  type HelperId,
} from '../../protocol.ts'
import type { LaneData } from '../ticket-page.ts'
import { C } from '../views.tsx'
import type { FactoryView } from './factory.ts'

// What the menus' builders (items/*.ts) take from App: the open chat, and App's popup setter and RPC runner.
export type Cur = NonNullable<ReturnType<typeof selectedRow>>
export type SetPop = (p: Pop | null | ((m: Pop | null) => Pop | null)) => void
export type Run = (p: Promise<unknown>) => unknown
// An answer typed over its card, sent: both close, for the card asks for a thing done.
export const closeBoth = (p: Pop | null) => (p?.k === 'rename' ? (p.up?.up ?? null) : p)

// A choice's pick that cannot be undone asks first; it nests under that choice, so another key goes back to it. y acts
// and closes that choice too: it shows the state from before. Call it from a choice's opts only.
export const sure = (setPop: SetPop, text: string, act: () => unknown) =>
  setPop((p) => ({
    k: 'choose',
    text,
    at: Date.now(),
    opts: { y: () => (setPop((q) => q?.up?.up ?? null), act()) },
    ...(p && { up: p }),
  }))

// unlessBusy's second confirm: it says what force does.
export const forced = (setPop: SetPop, go: (force: boolean) => Promise<unknown>, ask: string) =>
  unlessBusy(go, (y) => setPop({ k: 'choose', text: ask, opts: { y }, at: Date.now() }))

// ws: the workspace n just made ("host/id"): esc, or its "no chat" row, leaves it without one.
// The factory settings' agent pick (modelPick, as the chat's model menu): head, choices that are no agent's model (a
// gate's Off, TypeSafe), one checked hiding effort and fast; then the loadout's slots and each agent's listing. set
// writes a config at once (an effort or fast change too); null: a head choice's off.
type ConfigPick = {
  agents: readonly AgentKind[]
  cur: AgentConfig | null
  slots?: Slot[]
  head?: { label: string; checked: boolean; pick: () => Promise<unknown> }[]
  set: (c: AgentConfig) => Promise<unknown>
}
// A gate's pick (gateHead): Off, TypeSafe, claude's models.
export const gatePick = (
  cur: GateConfig | false | null | undefined,
  typesafe: string | undefined,
  set: (c: GateConfig | null) => Promise<unknown>,
): Omit<ConfigPick, 'slots'> => ({
  agents: ['claude'],
  cur: gateClaude(cur),
  head: gateHead(cur, typesafe, set),
  set: (c) => set({ ...c, agent: 'claude' }), // agents: claude's models alone
})
export const NEW_WS_SRC = ['branch', 'pr', 'ticket'] as const
export type NewWsSrc = (typeof NEW_WS_SRC)[number]
export const ADD_MODES = ['folder', 'clone', 'new'] as const
export type AddMode = (typeof ADD_MODES)[number]
// A new chat's place, fixed by n in a project of the chats layout: startChat's on host, labelled for the form.
export type ChatAt = { host: string; project: ProjectId; at: ChatPlace; label: string }
// A plan handed off (h) and where its chat goes, fixed: by ids, as the store may not list a workspace just made.
export type HandoffTo = { h: Handoff; host: string; workspace: WorkspaceId; project: ProjectId; label: string }
// A chat that makes a kit: the kits' source, its projects by the form's label.
export type KitAt = { host: string; projects: { label: string; id: ProjectId }[] }
export type FormPop = {
  k: 'form'
  kind: 'new' | 'import'
  values: Record<string, string>
  focus: number
  ws?: string
  place?: ChatAt
  handoff?: HandoffTo
  kit?: KitAt
}
// Menus: the palette (^k: chats, workspaces, actions) and its views help (?) and activity (/log), models (/model;
// back: the new-chat form it fills), add (add project; q is the path), checks (c: the workspace PR's CI checks; enter
// opens one), board (B: the project's posts; q the post typed), host (H: the machine and its hostd, logins,
// installs), usage (/usage: context and plan limits), trust (p: the project's trust mode), tickets (T: a new workspace from one), newWs (n's source
// list: a branch, a PR or a ticket; each pick opens the new-chat form there, the workspace made as the chat starts),
// newChat (n in a git project, or in a folder with repositories: where the chat runs), facSettings (the host popup's factory settings),
// modelPick (a factory setting's model: pick's agents' listed models on host and project, set writes the one picked).
// up: the popup this one was opened from (a menu's row, a tasks' x): esc goes back to it, its query and row kept.
export type Pop = { up?: Pop } & (
  | {
      k: 'menu'
      kind:
        | 'palette'
        | 'help'
        | 'log'
        | 'models'
        | 'box' // /run: where the chat runs its commands
        | 'add'
        | 'checks'
        | 'host'
        | 'acpCatalog' // the host popup's: the ACP agents that install there
        | 'usage'
        | 'accounts'
        | 'usageLimit'
        | 'queue'
        | 'todos'
        | 'trust'
        | 'turns'
        | 'subs'
        | 'subSteps' // a subagent's steps (its /subs row's enter), live: call
        | 'arts'
        | 'tickets'
        | 'factory'
        | 'facSettings'
        | 'modelPick'
        | 'labs'
        | 'devices'
        | 'devicesPick' // /devices' places, or one device's acts
        | 'archive'
        | 'terms' // /terminals: the spaces of the hosts' terminals
        | 'termsPick' // where one of them moves
        | 'snooze' // z: until when
        | 'automations'
        | 'helpers'
        | 'groups'
        | 'kits'
        | 'kitEdit'
        | 'kitSec'
        | 'kitPick'
        | 'env'
        | 'permissions'
        | 'subchats'
        | 'statusline'
        | 'prefs'
        | 'findings'
        | 'statuses'
        | 'search'
        | 'decisions'
        | 'board'
        | 'newWs'
        | 'newChat'
      q: string
      idx: number
      sel?: string
      home?: true // a sel gone (its row went as rows loaded) selects the first row that runs, not nothing
      back?: FormPop
      host?: string
      project?: ProjectId
      how?: TurnsHow
      rows?: Item[]
      call?: string
      title?: string
      pick?: ConfigPick
      fv?: FactoryView // /factory's view (tab or v)
      boss?: boolean // the foreman's page in its place
      unfold?: boolean // its YOU strip unfolded
      legend?: true // /factory's ?: the vocabulary over the screen
      metrics?: true // /factory's m: the numbers over the screen
      bf?: BoardFilter // the board's view (none: all); q is its post typed, reply the post it answers
      bl?: true // the board's list of views has the keys (tab), not its feed
      ml?: string // the muted label's row it stands on (its key)
      untag?: true // the board's prompt without its view's tag (x took it off)
      reply?: PostId
      browsers?: { id: string; name: string }[] // /prefs: those installed here, looked for as it opens
      all?: true // the board of all projects (DD-239); host and project: the open one's, where a post goes by default
      only?: string // all projects' view of one project (its FeedScope key)
      to?: string // all projects': the project a post goes to (ctrl+p cycles); none: the open one
      repos?: ProjectId[] // newChat: a new task's repositories (none: all)
      src?: NewWsSrc // newWs (n): where the workspace comes from, tab cycles; q is the filter
      // add's tab (shift+tab cycles; none: folder): folder's q is the path; clone's the source typed; new's the name.
      // root: the folder clone and new make theirs in (folder's dir when it left); owner: the gh owner listed or
      // created under (none: gh's login); github: new makes the GitHub repo too.
      mode?: AddMode
      root?: string
      owner?: string
      forge?: ForgeKind // the repos' forge ; none: GitHub
      github?: true
      group?: GroupId // /groups: the open group (its folders); folder: the open folder of it
      folder?: string
      auto?: AutomationId // /automations: the one shown
      helper?: HelperId // /helpers: the one shown, on host
    }
  // One letter picks (see letter); a yes/no question is the lone option y, with no hint. by: the letter that opened it.
  // doc: markdown shown above it (a delivered factory document, a ticket), ↑/↓ scroll it; note: the line over it
  // (default: the factory's). title: the popup's, in place of confirm. ask, dispute, verdict: a line item's open
  // question, open dispute and latest verdict, as its chat shows them (views.tsx); a dispute or verdict scrolls as a doc.
  // card: the head of the approval block (cards.tsx AskBlock) the doc is shown in, as the app's: a document to accept,
  // a report to see.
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
      ask?: WaitOf<'question'>
      dispute?: WaitOf<'dispute'>
      verdict?: FactoryItem['verdict']
      verdictBy?: string
      lane?: LaneData
      talk?: Dialogue // a ticket's (items/talk.ts)
      fmt?: Cell[] // a factory card's PHASE COND DETAIL, under its text
      story?: Cell[][] // a factory card's history (and its details), under the rest
      relist?: (ls: { h: string; r: Result<'factory.list'> }[]) => Promise<Pop>
      onClose?: () => void // esc, or a key that picks nothing, closed it (not a pick, not a popup put in its place)
    }
  | FormPop
  | { k: 'tasks'; at?: string; open?: string; ended?: boolean } // /tasks: the chat's background tasks; at: the selected row's id (use-running.ts rowId), open: the row opened under itself, ended: the ended ones unfolded
  | { k: 'log'; key: string } // a failed hidden install's log (client/installs/installs.ts), by its key: r retry, t terminal
  // l: a workspace label or chat title; picks: answers ←→ puts in (a kit's question, kitAsk); hide: a secret, shown as dots
  | {
      k: 'rename'
      text: string
      q: string
      save: (v: string) => Promise<unknown>
      picks?: string[]
      hide?: boolean
      note?: string // a hint under the input
    }
  | { k: 'approve'; key: Key; id: string; at: number }
) // !: a chat's approval on the notice line (no popup)
// A menu row; keep: running it leaves the menu open (effort, fast). id: a live list's row, which the selection
// follows (the menu's sel) as rows come and go; a selected row gone selects nothing. shift: shift+↑↓ moves the row
// (d: up -1, down 1), as /factory's queued ones in their queue. lines: the row drawn as these coloured lines in place of
// left and right (still its filter text); a Cell is text, its colour and bold, or 'spin', the shared ticker's frame; rev: reversed, bold (a badge, a band); since: its
// text, then the time since at (Elapsed).
export type Cell =
  | [string, string]
  | [string, string, 'b' | 'rev']
  | [string, string, 'since', number, boolean?] // whole: seconds, not tenths
  | 'spin'
// The turns picker's act on the turn picked.
export type TurnsHow = 'chat' | 'workspace' | 'host' | 'sub' | 'handoff' | 'reset' | 'review'
export type Item = {
  lines?: Cell[][]
  left: string
  right: string
  elapsedFrom?: number
  run?: () => unknown
  keep?: boolean
  fg?: string
  glyph?: [string, string]
  add?: () => unknown
  view?: () => unknown
  shift?: (d: -1 | 1) => unknown
  keys?: Record<string, () => unknown> // a letter menu's row (/archive): its own keys, by keyId
  id?: string
  sticky?: boolean // shown whatever the menu's query (a message hit: the host matched it)
  head?: true // a group's heading: never selected, shown while a row under it is
  cur?: boolean // the current value (its ✓): an unfiltered menu's selection starts on it, so every row needs an id
}
// A group's heading row: dim, it runs nothing.
export const heading = (title: string): Item => ({ left: `── ${title} ──`, right: '', fg: C.dim, head: true })
// A note in a menu (loading, an error, a hint): shown whatever the query, enter keeps the menu open.
export const note = (left: string, fg = C.dim): Item => ({ left, right: '', fg, sticky: true, keep: true })
// A menu's filter: a heading is shown with a row under it, not by its own text.
export const underHead = (x: Item, i: number, a: Item[]) => !x.head || (!!a[i + 1] && !a[i + 1]!.head)
// The groups' rows, each under its heading; a group without rows has no heading.
export const grouped = (gs: [string, Item[]][]): Item[] =>
  gs.flatMap(([h, rows]) => (rows.length ? [heading(h), ...rows] : []))

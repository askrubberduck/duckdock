// The app's preferences (localStorage), read once and cached; the theme follows them. The language: serve's prefs file
// (shared-prefs.ts), applied here. And last.ts's store.
import { NO_MARKS, type BoardMarks, type MarksStore } from '../client/board/board.ts'
import type { WsLayout } from '../client/domains/layout.ts'
import type { HostMoves } from '../client/domains/moves.ts'
import type { LastStore } from '../client/last.ts'
import { isLayout } from '../client/layout.ts'
import type { PrefLang } from '../client/prefs.ts'
import { changed } from '../client/store.ts'
import { langOf, setLang } from '../i18n/index.ts'
import { asGroupId } from '../protocol/ids.ts'
import type { AddMode } from './dialogs/add-project.tsx'
import { invoke, tauri } from './tauri.ts'

export interface Prefs {
  fontSize: number
  fontFamily: string
  scrollback: number
  editor: 'code' | 'zed' | 'custom'
  editorTemplate: string // custom: argv words, {dir} {file} {host} substituted by serve
  notify: { approval: boolean; turn: boolean; error: boolean; script: boolean; board: boolean; auto: boolean }
  theme: 'system' | 'light' | 'dark' // system: the OS scheme
  chatWidth: 'narrow' | 'medium' | 'full' // the chat column (Settings › Appearance)
  dockLimits: 'host' | 'all'
  zoom: number // %, the desktop window's (one of ZOOMS); a browser zooms itself
  lineNumbers: boolean // the file tab's and the diff's (Settings › App, under Open with)
  htmlFull: boolean // an HTML file opens with its scripts and files (hooks/use-html-page.ts), not as the safe preview
  showCost: boolean // turn cost in chat and the Status panel (an API-equivalent estimate)
  recent: string[] // "host/workspaceId", last picked first (palette)
  host?: string // the host the sidebar shows (main.tsx); absent or no longer configured: local
  lastWs: Record<string, string> // host -> the workspace open there last (acts/workspace.ts switchHost)
  recentDirs: Record<string, string[]> // host -> parents of the last added project paths (folder picker)
  addMode?: AddMode // Add project's tab last picked (dialogs/add-project.tsx); absent: Folder
  sideWidth?: number // px, dragged; absent: the stylesheet's default
  subWidth?: number // px, the child slot's (panes/sub.tsx), dragged
  leftOpen: boolean // the sidebar (main.tsx, ⌘B)
  bypassNoted?: boolean // the first chat's "runs in bypass" line was shown (main.tsx)
  projOpen?: Record<string, boolean> // a sidebar project (Group key) opened or folded by the human; absent: open unless quiet
  laterOpen?: boolean // the snoozed chats under Needs you, folded when false
  doneOpen?: boolean // the done chats, unfolded
  archOpen?: boolean // the sidebar's Archived section, unfolded
  diffStyle?: 'unified' | 'split' // All changes (files/diff.tsx); absent: unified
  prOldest?: boolean // the PR tab's activity, oldest first (pr/activity.tsx); absent: newest first
  stackFolded?: boolean // the panel's stack block folded (pr/parts.tsx StackBlock)
  hostExpert?: boolean // the host form's Expert switch (hosts/hostform.tsx), Add host's and Settings › Connection's
  board?: Record<string, BoardMarks> // "host/projectId" -> what the human read of its board and the labels muted
}

// last.ts's store for the app: a key of its own, so another window's prefs write never puts back an old one.
const LAST_KEY = 'duckdock.last'

export const lastPref: LastStore = {
  load: () => {
    try {
      return JSON.parse(localStorage.getItem(LAST_KEY)!)
    } catch {}
  },
  save: (l) => {
    try {
      localStorage.setItem(LAST_KEY, JSON.stringify(l))
    } catch {}
  },
}

// The host moves that wait for their hosts (client/kits/reads.ts followMoves): host -> { to, from? }, a key of their own.
const MOVES_KEY = 'duckdock.moves'

export const movesPref = {
  load: (): HostMoves => {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(MOVES_KEY) ?? '{}')
      if (typeof v === 'object' && v)
        return Object.fromEntries(
          Object.entries(v).flatMap(([h, x]: [string, unknown]) =>
            typeof x === 'object' && x && 'to' in x && typeof x.to === 'string'
              ? [
                  [
                    h,
                    {
                      to: asGroupId(x.to),
                      ...('from' in x && typeof x.from === 'string' && { from: asGroupId(x.from) }),
                    },
                  ],
                ]
              : [],
          ),
        )
    } catch {}
    return {}
  },
  save: (m: HostMoves) => {
    try {
      localStorage.setItem(MOVES_KEY, JSON.stringify(m))
    } catch {}
  },
}

// The subagents the human hid from a chat's children list (client/scope.ts keepHidden), by chat key.
// ponytail: a gone chat's ids stay stored; prune them by the chats if it grows.
const HIDDEN_KEY = 'duckdock.hiddenSubs'
export const hiddenPref = {
  load: (): Record<string, string[]> => {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '{}')
      if (typeof v === 'object' && v)
        return Object.fromEntries(
          Object.entries(v).flatMap(([k, ids]: [string, unknown]) =>
            Array.isArray(ids) ? [[k, ids.filter((x): x is string => typeof x === 'string')]] : [],
          ),
        )
    } catch {}
    return {}
  },
  save: (by: Record<string, string[]>) => {
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(by))
    } catch {}
  },
}

// Each workspace's main area (hooks/use-panes.ts), by "host/workspaceId", its tabs by what they show: a key of its own.
// Its version goes up when the panes' grammar changes: the older layouts go.
const LAYOUT_KEY = 'duckdock.layout.2'
try {
  localStorage.removeItem('duckdock.layout')
} catch {}

let layoutSaved = '' // the last value written: an equal one is not written again

export const layoutPref = {
  load: (): Record<string, WsLayout> => {
    const out: Record<string, WsLayout> = {}
    try {
      const v: unknown = JSON.parse((layoutSaved = localStorage.getItem(LAYOUT_KEY) ?? '{}'))
      if (typeof v === 'object' && v)
        for (const [k, x] of Object.entries(v))
          if (
            typeof x === 'object'
            && x
            && 'tree' in x
            && isLayout(x.tree)
            && 'focus' in x
            && typeof x.focus === 'string'
          )
            out[k] = {
              tree: x.tree,
              focus: x.focus,
              ...('chat' in x && typeof x.chat === 'string' && { chat: x.chat }),
              ...('width' in x && typeof x.width === 'number' && x.width > 0 && { width: x.width }),
              ...('strip' in x && x.strip === true && { strip: true }),
            }
    } catch {}
    return out
  },
  save: (m: Record<string, WsLayout>) => {
    const v = JSON.stringify(m)
    if (v === layoutSaved) return
    try {
      localStorage.setItem(LAYOUT_KEY, (layoutSaved = v))
    } catch {}
  },
}

const PREFS_KEY = 'duckdock.prefs' // index.html reads its theme before the first paint

const DEFAULTS: Prefs = {
  fontSize: 12,
  fontFamily: 'Menlo, Monaco, monospace',
  scrollback: 5000,
  editor: 'code',
  editorTemplate: 'subl {file}',
  notify: { approval: true, turn: true, error: true, script: true, board: true, auto: true },
  theme: 'system',
  chatWidth: 'narrow',
  dockLimits: 'host',
  zoom: 100,
  lineNumbers: true,
  htmlFull: false,
  showCost: false,
  recent: [],
  lastWs: {},
  recentDirs: {},
  leftOpen: true,
}

let cached: Prefs | null = null

export function prefs(): Prefs {
  if (cached) return cached
  let saved: Partial<Prefs> = {}
  try {
    saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') ?? {}
  } catch {}
  return apply(
    (cached = {
      ...DEFAULTS,
      ...saved,
      dockLimits: saved.dockLimits === 'all' ? 'all' : DEFAULTS.dockLimits,
      notify: { ...DEFAULTS.notify, ...saved.notify },
    }),
  )
}

export function setPrefs(p: Partial<Prefs>) {
  cached = { ...prefs(), ...p }
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(cached))
  } catch {}
  apply(cached)
  changed()
}

// The language applied last: only the first paint's, until serve's prefs file comes again (shared-prefs.ts syncLoadout).
const LANG_KEY = 'duckdock.lang'
// auto: the browser's language. The caller re-renders (changed).
export function applyLang(lang: PrefLang) {
  const l = lang === 'auto' ? langOf(globalThis.navigator?.language) : lang
  setLang(l)
  const el = globalThis.document?.documentElement // a test's document may have none
  if (el) el.lang = l
  try {
    localStorage.setItem(LANG_KEY, l)
  } catch {}
}

function apply(p: Prefs) {
  if (typeof document !== 'undefined') {
    const el = document.documentElement
    if (p.theme === 'system') delete el.dataset.theme
    else el.dataset.theme = p.theme
    el.dataset.chatWidth = p.chatWidth
    // the status bar's colour (a home-screen app): the page's ground in the theme just set; none before the sheet
    // loads, so serve's default stays
    const bg = globalThis.getComputedStyle?.(el).getPropertyValue('--bg').trim() // a test's document may have none
    if (bg) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg)
    // the desktop window's zoom; tokens.css keeps the title bar at screen size (a browser zooms itself)
    if (tauri) el.style.setProperty('--zoom', String(p.zoom / 100))
  }
  invoke('plugin:webview|set_webview_zoom', { label: 'main', value: p.zoom / 100 })
  return p
}

export const ZOOMS = [80, 90, 100, 110, 125, 150]
// ⌘= / ⌘−: the next step up or down from the current zoom, kept within ZOOMS.
export const stepZoom = (cur: number, dir: 1 | -1) =>
  dir > 0 ? (ZOOMS.find((z) => z > cur) ?? ZOOMS.at(-1)!) : (ZOOMS.findLast((z) => z < cur) ?? ZOOMS[0]!)
let hint: string | null = null
try {
  hint = localStorage.getItem(LANG_KEY)
} catch {}
applyLang(hint ? langOf(hint) : 'auto')
prefs() // the theme is set before the first render

// The system's prefers-reduced-motion: ui.css stops the CSS motion, script motion asks this.
export const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
// What the human read of a board and the labels muted (client/board/board.ts), the app's, in its prefs by "host/projectId".
export const prefsMarks: MarksStore = {
  load: (k) => prefs().board?.[k] ?? NO_MARKS,
  save: (k, m) => setPrefs({ board: { ...prefs().board, [k]: m } }),
}

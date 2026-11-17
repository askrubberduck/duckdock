// The app's preferences (localStorage), read once and cached; the language and theme follow them. And last.ts's store.
import type { LastStore } from '../client/last.ts'
import { groups, hostProjects, inProjOrder } from '../client/sidebar.ts'
import { changed } from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { langOf, setLang } from '../i18n/index.ts'

export interface Prefs {
  fontSize: number
  fontFamily: string
  scrollback: number
  editor: 'code' | 'zed' | 'custom'
  editorTemplate: string // custom: argv words, {dir} {file} {host} substituted by serve
  notify: { approval: boolean; turn: boolean; error: boolean; script: boolean; board: boolean }
  lang: 'auto' | 'en' | 'ru' // auto: the browser's language
  theme: 'system' | 'light' | 'dark' // system: the OS scheme
  chatWidth: 'narrow' | 'medium' | 'full' // the chat column (Settings › Appearance)
  showCost: boolean // turn cost in chat and the Status panel (an API-equivalent estimate)
  recent: string[] // "host/workspaceId", last picked first (palette)
  host?: string // the host the sidebar shows (main.tsx); absent or no longer configured: local
  lastWs: Record<string, string> // host -> the workspace open there last (acts/workspace.ts switchHost)
  recentDirs: Record<string, string[]> // host -> parents of the last added project paths (folder picker)
  sideWidth?: number // px, dragged; absent: the stylesheet's default
  panelWidth?: number
  sideOpen: boolean // the right column: the panel over the dock (dock.tsx Side)
  leftOpen: boolean // the sidebar (main.tsx, ⌘B)
  bypassNoted?: boolean // the first chat's "runs in bypass" line was shown (main.tsx)
  dockHeight?: number // px, dragged
  dockMin?: boolean // the dock under the panel folded down to its tab row (dock.tsx)
  projOrder?: string[] // the sidebar's projects (sidebar.ts Group keys) as dragged; new projects go last
  projOpen?: Record<string, boolean> // a sidebar project (Group key) opened or folded by the human; absent: open unless quiet
  archOpen?: boolean // the sidebar's Archived section, unfolded
  diffStyle?: 'unified' | 'split' // All changes (diff.tsx); absent: unified
  hostExpert?: boolean // the host form's Expert switch (hostform.tsx), Add host's and Settings › Connection's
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

const PREFS_KEY = 'duckdock.prefs' // index.html reads its theme before the first paint

const DEFAULTS: Prefs = {
  fontSize: 12,
  fontFamily: 'Menlo, Monaco, monospace',
  scrollback: 5000,
  editor: 'code',
  editorTemplate: 'subl {file}',
  notify: { approval: true, turn: true, error: true, script: true, board: true },
  lang: 'auto',
  theme: 'system',
  chatWidth: 'full',
  showCost: false,
  recent: [],
  lastWs: {},
  recentDirs: {},
  sideOpen: true,
  leftOpen: true,
}

let cached: Prefs | null = null

export function prefs(): Prefs {
  if (cached) return cached
  let saved: Partial<Prefs> = {}
  try {
    saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') ?? {}
  } catch {}
  if ((saved as { dockOpen?: boolean }).dockOpen === false) saved.dockMin ??= true // before 0.2.69 the dock hid apart: it stays out of the way, folded
  return apply((cached = { ...DEFAULTS, ...saved, notify: { ...DEFAULTS.notify, ...saved.notify } }))
}

// A host's projects in the nav and search as the sidebar orders them.
export const navProjects = (h: HostState) => hostProjects(h, prefs().projOrder)
// The project groups across hosts (only: just that host's) in the order they were dragged into.
export const navGroups = (hosts: HostState[], only?: string | null) =>
  inProjOrder(groups(hosts, only), (g) => g.key, prefs().projOrder)

export function setPrefs(p: Partial<Prefs>) {
  cached = { ...prefs(), ...p }
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(cached))
  } catch {}
  apply(cached)
  changed()
}

function apply(p: Prefs) {
  const l = p.lang === 'auto' ? langOf(globalThis.navigator?.language) : p.lang
  setLang(l)
  if (typeof document !== 'undefined') {
    const el = document.documentElement
    el.lang = l
    if (p.theme === 'system') delete el.dataset.theme
    else el.dataset.theme = p.theme
    el.dataset.chatWidth = p.chatWidth
  }
  return p
}
prefs() // the language and theme are set before the first render

// The system's prefers-reduced-motion: ui.css stops the CSS motion, script motion (diff.tsx, use-flip.ts) asks this.
export const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

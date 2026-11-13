import { type TextareaRenderable, type KeyBinding as TextareaKeyBinding } from '@opentui/core'

import { state, notify } from '../client/store.ts'
import { t } from '../i18n/index.ts'
// What App's modules share without React: focus and tab names, workspaces rows, the popup chain, and the
// host and project lookups on the store.
import type { Pop } from './items/pop.ts'

export const NEW = () => t('tui.new')
// The workspaces list; the main view's: the composer (a chat tab), the changes' file list, the scripts' list, or the
// main view showing a list's row (enter: a workspace's info, a script's log).
export type Focus = 'ws' | 'changes' | 'scripts' | 'main' | 'composer'
export type Tab = 'chats' | 'changes' | 'scripts' // the main view's tab
// The popup esc goes back to: up, or the new-chat form a model menu fills.
export const parentOf = (p: Pop) => p.up ?? (p.k === 'menu' ? p.back : undefined)
// A choice that scrolls (↑↓ and page keys): its doc, dispute or verdict in a scrollbox (docRef).
export const scrolls = (p: Pop) => p.k === 'choose' && (p.doc !== undefined || !!p.dispute || !!p.verdict || !!p.story)

// "p:host/projectId" or "w:host/workspaceId" (a workspaces panel row) -> what it points at.
export function place(id: string | undefined) {
  if (!id) return
  const i = id.lastIndexOf('/')
  const h = state.hosts.find((x) => x.name === id.slice(2, i))
  const w = id[0] === 'w' ? h?.workspaces.find((x) => x.id === id.slice(i + 1)) : undefined
  const p = h?.projects.find((x) => x.id === (w ? w.projectId : id.slice(i + 1)))
  return h && p ? { h, p, w } : undefined
}
export const wsId = (host: string, id: string) => `w:${host}/${id}`
export type Place = NonNullable<ReturnType<typeof place>>

// Diff and script loads wait this long after the selection last changed.
export const LOAD_DELAY = 150
export const COMPOSER_MAX = 6
// The rows a multi-line input's text takes, wrapped. (virtualLineCount stops at the rows already shown.)
export const textRows = (ta: TextareaRenderable) =>
  Math.min(COMPOSER_MAX, Math.max(1, ta.editorView.getTotalVirtualLineCount()))
// Enter sends; alt-enter, shift-enter (kitty keyboard) and ^j insert a newline.
export const COMPOSER_KEYS: TextareaKeyBinding[] = [
  { name: 'return', action: 'submit' },
  { name: 'kpenter', action: 'submit' },
  { name: 'return', meta: true, action: 'newline' },
  { name: 'return', shift: true, action: 'newline' },
]
export const ctxOf = (f: Focus): Exclude<Focus, 'composer'> | 'chats' => (f === 'composer' ? 'chats' : f)
export const SLASH_MAX = 8
// Shell mode: the draft starts with "!" (typed, pasted or kept from before), which the composer does not show.
export const isShell = (d: string | undefined) => !!d?.startsWith('!')
export const unbang = (d: string) => d.replace(/^!/, '')

export const run = (p: Promise<unknown>) => p.catch((e) => notify(`✕ ${e?.message ?? e}`))
export const findProject = (host: string, id: string) =>
  state.hosts.find((h) => h.name === host)?.projects.find((p) => p.id === id)
export const connectedHosts = () => state.hosts.filter((h) => h.connected).map((h) => h.name)
export function wsChoices(host: string) {
  const h = state.hosts.find((x) => x.name === host)
  return (h?.workspaces ?? []).map((w) => ({
    id: w.id,
    projectId: w.projectId,
    label: `${h!.projects.find((p) => p.id === w.projectId)?.name ?? '?'}/${w.name}`,
  }))
}

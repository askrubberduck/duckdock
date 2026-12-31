// What App's modules share without React: focus and tab names, workspaces rows, the popup chain, and the
// host and project lookups on the store.
import { type TextareaRenderable, type KeyBinding as TextareaKeyBinding } from '@opentui/core'

import { chatRows, putAwayWs } from '../client/sidebar.ts'
import { state } from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { Project, Session } from '../protocol.ts'
import type { FormPop, Pop } from './items/pop.ts'

export const NEW = () => t('tui.new')
// The workspaces list; the main view's: the composer (a chat tab), the changes' file list, the scripts' list, or the
// main view showing a list's row (enter: a workspace's info, a script's log).
export type Focus = 'ws' | 'changes' | 'scripts' | 'main' | 'composer'
export type Tab = 'chats' | 'changes' | 'scripts' // the main view's tab
// The popup esc goes back to: up, or the new-chat form a model menu fills.
export const parentOf = (p: Pop) => p.up ?? (p.k === 'menu' ? p.back : undefined)
// A choice that scrolls (↑↓, j/k and page keys): its doc, dispute, verdict, story, lane or talk in a scrollbox (docRef).
export const scrolls = (p: Pop) =>
  p.k === 'choose' && (p.doc !== undefined || !!p.dispute || !!p.verdict || !!p.story || !!p.lane || !!p.talk)

// "p:host/projectId", "w:host/workspaceId" or "c:host/sessionId" (a workspaces panel row) -> what it points at; a
// chat's row (the chats layout): its chat (s) and the workspace it runs in.
export function place(id: string | undefined) {
  if (!id) return
  const i = id.lastIndexOf('/')
  const h = state.hosts.find((x) => x.name === id.slice(2, i))
  const s = id[0] === 'c' ? h?.sessions.find((x) => x.id === id.slice(i + 1)) : undefined
  const w =
    id[0] === 'w'
      ? h?.workspaces.find((x) => x.id === id.slice(i + 1))
      : s && (h!.workspaces.find((x) => x.id === s.workspace.id) ?? s.workspace)
  const p = h?.projects.find((x) => x.id === (w ? w.projectId : id.slice(i + 1)))
  return h && p ? { h, p, w, s } : undefined
}
export const wsId = (host: string, id: string) => `w:${host}/${id}`
export const chatId = (host: string, id: string) => `c:${host}/${id}`
// A chat's row: its own in a project of the chats layout, or put away with all of its workspace's (the shelf's), else
// its workspace's.
export const rowOf = (host: string, s: Session) => {
  const h = state.hosts.find((x) => x.name === host),
    own = s.away && h && putAwayWs(h, s.workspace)
  return own || findProject(host, s.workspace.projectId)?.layout === 'chats'
    ? chatId(host, s.id)
    : wsId(host, s.workspace.id)
}
// A project of the chats layout on its host (each host lists its own copy): its chat rows, in panel order
// (client/sidebar.ts chatRows).
export const chatsIn = (h: HostState, p: Project) =>
  chatRows({ key: p.id, name: p.name, on: [{ h, p }] }, [], state.selected)
// The row an explicit open (the palette, a ticket, a move) shows: a live workspace of a chats-layout project has none,
// so its latest chat's, else its project's (an empty project: its "no chats" line under it).
export function shownRow(id: string) {
  const x = id[0] === 'w' ? place(id) : undefined
  if (!x?.w || x.w.parent || x.p.layout !== 'chats' || x.w.archivedAt) return id // a task's repository: a row under it
  const r = chatsIn(x.h, x.p).find((c) => c.w.id === x.w!.id)
  return r ? chatId(x.h.name, r.s.id) : `p:${x.h.name}/${x.p.id}`
}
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

export const findProject = (host: string, id: string) =>
  state.hosts.find((h) => h.name === host)?.projects.find((p) => p.id === id)
// The project the new-chat form's chat will be of, as its fields stand.
export const formProject = (f: FormPop) =>
  f.handoff?.project
  ?? f.place?.project
  ?? (f.kit
    ? f.kit.projects.find((p) => p.label === f.values.project)?.id
    : wsChoices(f.values.host ?? '').find((c) => c.label === f.values.workspace)?.projectId)
// A chat's project's tracker scope (Project.approvedOrigin): its ticket listing's and views' origin.
export const chatOrigin = (c: { host: { name: string }; session: { workspace: { projectId: string } } }) =>
  findProject(c.host.name, c.session.workspace.projectId)?.approvedOrigin ?? undefined
export function wsChoices(host: string) {
  const h = state.hosts.find((x) => x.name === host)
  return (h?.workspaces.filter((w) => !w.parent) ?? []).map((w) => ({
    id: w.id,
    projectId: w.projectId,
    label: `${h!.projects.find((p) => p.id === w.projectId)?.name ?? '?'}/${w.name}`,
  }))
}

/** @jsxImportSource react */
// The New workspace screen's places (chat/new-place.tsx): the project's spots (new-ws.ts spots).
import { SPOT_LABEL, spots, type Placed, type Spot } from '../../client/new-ws.ts'
import { t, type MsgKey } from '../../i18n/index.ts'
import type { Project } from '../../protocol.ts'

export type PlaceRow = {
  id: string
  label: string
  mono?: boolean
  hint?: string
  key?: string
  sel?: boolean
  act: () => void
}
type PlacesModel = { p: Project; repos: Project[]; dir: string; value: Placed } // repos: a new task's (task-folder.ts reposIn)

// The screen's order (new-chat-ws.html): a new branch first, its keys 1–5 by it. The TUI's n keeps spots()'s order and
// has no keys.
const ORDER: Spot[] = ['task', 'new', 'folder', 'branch', 'pr', 'ticket']
const HINT: Record<Exclude<Spot, 'folder'>, MsgKey> = {
  task: 'newWs.hint.task',
  new: 'newWs.hint.new',
  branch: 'newWs.hint.branch',
  pr: 'newWs.hint.pr',
  ticket: 'newWs.hint.ticket',
}
// mono: the hint is the folder's path; a source picked: its name in the hint
export const placeRows = ({ p, repos, dir, value }: PlacesModel, { pick }: { pick: (s: Spot) => void }) => {
  const ss = spots(p, repos)
  return ORDER.filter((s) => ss.includes(s)).map((s, i): PlaceRow => ({
    id: s,
    label: t(SPOT_LABEL[s]),
    mono: s === 'folder',
    hint: s === 'folder' ? dir : value.spot === s && value.name ? value.name : t(HINT[s]),
    key: `${i + 1}`,
    sel: value.spot === s,
    act: () => pick(s),
  }))
}

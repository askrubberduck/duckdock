/** @jsxImportSource react */
// The New workspace screen's places (new-place.tsx): the project's spots (new-ws.ts spots), then its live workspaces.
import { SPOT_KEY, spots, type Placed, type Spot } from '../../client/new-ws.ts'
import { wsLabel } from '../../client/store.ts'
import { t, tn, type MsgKey } from '../../i18n/index.ts'
import type { Project, Workspace } from '../../protocol.ts'
import { Icon, type IconName } from '../ui/icons.tsx'

export type PlaceRow = {
  id: string
  glyph: React.ReactNode
  label: string
  mono?: boolean
  hint?: string
  key?: string
  sel?: boolean
  act: () => void
}
type PlacesModel = { p: Project; dir: string; wss: Workspace[]; value: Placed; chats: (w: Workspace) => number }
type PlacesActions = { pick: (s: Spot) => void; open: (w: Workspace) => void }

const GLYPH: Record<Spot, IconName> = {
  folder: 'folder',
  new: 'plus',
  branch: 'gitBranch',
  pr: 'pullRequest',
  ticket: 'listChecks',
}
const LABEL: Record<Spot, MsgKey> = {
  folder: 'newWs.folder',
  new: 'modal.src.new',
  branch: 'newWs.branch',
  pr: 'newWs.pr',
  ticket: 'newWs.ticket',
}

export const placeRows = ({ p, dir, wss, value, chats }: PlacesModel, { pick, open }: PlacesActions) => ({
  spots: spots(p).map((s): PlaceRow => ({
    id: s,
    glyph: <Icon name={GLYPH[s]} />,
    label: s === 'folder' ? dir : t(LABEL[s]),
    mono: s === 'folder',
    hint: s === 'folder' ? t('newWs.folder') : value.spot === s ? value.name : undefined,
    key: SPOT_KEY[s],
    sel: value.spot === s,
    act: () => pick(s),
  })),
  wss: wss
    .filter((w) => w.mode !== 'folder')
    .map((w): PlaceRow => ({
      id: w.id,
      glyph: <Icon name="gitBranch" />,
      label: wsLabel(w),
      mono: true,
      hint: [w.branch, tn('newChat.chats', chats(w))].filter(Boolean).join(' · '),
      act: () => open(w),
    })),
})

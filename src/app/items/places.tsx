/** @jsxImportSource react */
// The New workspace screen's places (new-place.tsx): the project's spots (new-ws.ts spots).
import { SPOT_KEY, SPOT_LABEL, spots, type Placed, type Spot } from '../../client/new-ws.ts'
import { t } from '../../i18n/index.ts'
import type { Project } from '../../protocol.ts'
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
type PlacesModel = { p: Project; dir: string; value: Placed }

const GLYPH: Record<Spot, IconName> = {
  folder: 'folder',
  new: 'plus',
  branch: 'gitBranch',
  pr: 'pullRequest',
  ticket: 'listChecks',
}

export const placeRows = ({ p, dir, value }: PlacesModel, { pick }: { pick: (s: Spot) => void }) =>
  spots(p).map((s): PlaceRow => ({
    id: s,
    glyph: <Icon name={GLYPH[s]} />,
    label: s === 'folder' ? dir : t(SPOT_LABEL[s]),
    mono: s === 'folder',
    hint: s === 'folder' ? t('newWs.folder') : value.spot === s ? value.name : undefined,
    key: SPOT_KEY[s],
    sel: value.spot === s,
    act: () => pick(s),
  }))

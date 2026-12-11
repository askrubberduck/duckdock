/** @jsxImportSource react */
// The New workspace screen's places (new-place.tsx): the project's spots (new-ws.ts spots).
import { SPOT_KEY, SPOT_LABEL, spots, type Placed, type Spot } from '../../client/new-ws.ts'
import { t } from '../../i18n/index.ts'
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
type PlacesModel = { p: Project; dir: string; value: Placed }

export const placeRows = ({ p, dir, value }: PlacesModel, { pick }: { pick: (s: Spot) => void }) =>
  spots(p).map((s): PlaceRow => ({
    id: s,
    label: s === 'folder' ? dir : t(SPOT_LABEL[s]),
    mono: s === 'folder',
    hint: s === 'folder' ? t('newWs.folder') : value.spot === s ? value.name : undefined,
    key: SPOT_KEY[s],
    sel: value.spot === s,
    act: () => pick(s),
  }))

// The containers of a host as both frontends say them: each one's name and state.
import { t } from '../i18n/index.ts'
import type { BoxList, BoxRow } from '../protocol.ts'
import type { Role } from './look.ts'
import type { HostState } from './types.ts'

const ROLE: Record<BoxRow['state'], Role> = { run: 'ok', build: 'warn', idle: 'muted', stopped: 'muted' }
export const boxLook = (b: BoxRow) => ({ role: ROLE[b.state], word: t(`box.state.${b.state}`) })
export const boxCount = (l: BoxList) =>
  t('box.count', { n: l.boxes.filter((b) => b.state === 'run' || b.state === 'idle').length, max: l.limits.max })
// The workspace as the sidebar names it, in its project; another host's as that host names it.
export const boxName = (b: BoxRow, h?: Pick<HostState, 'workspaces'>) => {
  const w = !b.machine && h?.workspaces.find((x) => x.id === b.workspace)
  return [b.from, b.project, w && (w.label ?? w.name)].filter(Boolean).join(' / ')
}

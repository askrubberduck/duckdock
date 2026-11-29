import type { LinkKind } from '../../client/links.ts'
import { CHECK_ROLE } from '../../client/look.ts'
import { checkTiming } from '../../client/prs.ts'
import { timer } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { type WsOps } from '../hooks/use-ws-ops.ts'
import { C } from '../views.tsx'
import { type Item } from './pop.ts'

const CHECK = { pass: '✓', fail: '✕', pending: '…', skipped: '–' } as const // a PR check's glyph, coloured by look.ts CHECK_ROLE
// c: the PR's checks (pr.view), in a menu.
export function checkItems(
  { prView }: { prView: WsOps['prView'] },
  { openLink }: { openLink: (u: string, kind: LinkKind) => void },
): Item[] {
  const v = prView?.v,
    err = prView?.err || v?.error
  if (err || !v) return [{ left: err || '…', right: '', fg: err ? C.err : C.dim }]
  if (!v.checks.length) return [{ left: t('pr.noChecks'), right: '', fg: C.dim }]
  return v.checks.map((c) => {
    const elapsed = checkTiming(c)
    return {
      left: c.name,
      glyph: [CHECK[c.state], C[CHECK_ROLE[c.state]]],
      right:
        c.state === 'skipped' ? t('pr.skipped') : elapsed?.to !== undefined ? timer(elapsed.to - elapsed.from) : '',
      elapsedFrom: elapsed?.to === undefined ? elapsed?.from : undefined,
      run: c.url ? () => openLink(c.url!, 'git') : undefined,
    }
  })
}

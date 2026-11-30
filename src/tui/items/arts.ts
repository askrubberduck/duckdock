// The workspace's artifacts popup (o): a row each, newest first, the published ones marked ●. Enter shows md and text
// in the main view; another type (pdf, html, an image) has its viewer in the app.
import { artName } from '../../client/artifacts.ts'
import { t } from '../../i18n/index.ts'
import { type Artifact, byteType, isHtml } from '../../protocol.ts'
import { type Item } from './pop.ts'

export function artsItems(
  { arts }: { arts: Artifact[] },
  { show, note }: { show: (a: Artifact) => unknown; note: (text: string) => void },
): Item[] {
  return arts.map((a) => ({
    left: `${a.kind === 'published' ? '●' : '○'} ${artName(a)}`,
    right: a.path,
    run: () => (byteType(a.path) || isHtml(a.path) ? note(t('tui.artInApp', { path: a.path })) : show(a)),
  }))
}

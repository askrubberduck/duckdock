import { fuzzy } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { ghShorthand, originKey, type Project } from '../../protocol.ts'
import { type AddProject } from '../hooks/use-add-project.ts'
import { C } from '../views.tsx'
import { type Item, type Pop } from './pop.ts'

// A row that is only a note (loading, gh's error, the owners): enter does nothing.
const note = (left: string, fg: string): Item => ({ left, right: '', fg, sticky: true, keep: true })

// Add project's clone tab: the host gh's repos of the owner (ctrl+o the next), filtered by the source typed, then the
// source itself (owner/repo or any git URL). Without gh its error is a note and a URL still clones. here: a repo the
// host has added already (pick opens it).
export function cloneItems(
  {
    m,
    repos,
    projects,
  }: { m: Extract<Pop, { k: 'menu' }>; repos: ReturnType<AddProject['reposOf']>; projects: Project[] },
  { pick }: { pick: AddProject['pick'] },
): Item[] {
  const src = m.q.trim(),
    r = repos?.r
  const added = new Set(projects.flatMap((p) => originKey(p.approvedOrigin ?? p.origin ?? '') ?? []))
  const head = !repos
    ? [note(t('common.loading'), C.dim)]
    : repos.err
      ? [note(repos.err, repos.gh ? C.warn : C.err)]
      : r!.owners.length
        ? [
            note(
              `${t('tui.add.owner')} ${r!.owners.map((o) => (o === (m.owner ?? r!.owners[0]) ? `[${o}]` : o)).join('  ')}`,
              C.dim,
            ),
          ]
        : []
  // the repo named exactly first, then fuzzy's order
  const list = (r?.repos ?? [])
    .filter((x) => fuzzy(src.toLowerCase(), x.name.toLowerCase()))
    .sort((a, b) => +(b.name === src) - +(a.name === src))
  return [
    ...head,
    ...list.map((x) => ({
      left: x.name,
      right: [
        added.has(originKey(ghShorthand(x.name) ?? '') ?? '') ? t('tui.add.here') : '',
        x.private ? t('tui.add.private') : '',
      ]
        .filter(Boolean)
        .join('  '),
      run: () => pick(m, x.name),
    })),
    ...(src && !list.some((x) => x.name === src)
      ? [{ left: t('tui.add.cloneSrc', { src }), right: '', run: () => pick(m, src) }]
      : []),
  ]
}

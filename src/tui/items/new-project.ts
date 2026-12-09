import { t } from '../../i18n/index.ts'
import { dirName, FORGES } from '../../protocol.ts'
import { forgeOf, inDir, rootOf, type AddProject } from '../hooks/use-add-project.ts'
import { C } from '../views.tsx'
import { type Item, note, type Pop, type SetPop } from './pop.ts'

// Add project's new tab: q is the name. The create row (a folder name typed), the root it goes in (enter edits it) and
// the forge's private repo (enter toggles, ctrl+o the owner, then the forge), off without the forge's CLI: its error is
// the row. The host is the prompt's.
export function newProjectItems(
  { m, repos }: { m: Extract<Pop, { k: 'menu' }>; repos: ReturnType<AddProject['reposOf']> },
  { create, editRoot, setPop }: { create: AddProject['create']; editRoot: AddProject['editRoot']; setPop: SetPop },
): Item[] {
  const name = m.q.trim(),
    root = rootOf(m),
    owner = m.owner ?? repos?.r?.owners[0],
    forge = FORGES[forgeOf(m)].name
  const github = !!m.github && !!owner && !repos?.err
  // The repo on, its owner the CLI's login, forge.repos not in yet (a host switched): create waits for the owner.
  const waiting = !!m.github && !owner && !repos
  return [
    waiting
      ? note(t('common.loading'), C.dim)
      : dirName(name)
        ? {
            left: t('tui.add.create', { path: inDir(root, name) }),
            right: github ? t('tui.add.withRepo', { repo: `${owner}/${name}`, forge }) : m.host!,
            run: () => create(m, github ? owner : undefined),
          }
        : note(t('tui.add.typeName'), C.dim),
    { left: `${t('tui.add.into')} ${root}`, right: '', keep: true, run: () => editRoot(m) },
    !repos
      ? note(`${forge}: ${t('common.loading')}`, C.dim)
      : repos.err
        ? note(`${forge}: ${repos.err}`, repos.gh ? C.warn : C.err)
        : {
            left: `${forge}: [${github ? 'x' : ' '}] ${t('tui.add.private')}  ${owner ?? ''}`,
            right: '',
            keep: true,
            run: () => setPop({ ...m, github: m.github ? undefined : true }),
          },
  ]
}

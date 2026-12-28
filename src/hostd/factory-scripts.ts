import type { FactFail, ProjectId, Quote } from '../protocol.ts'
import type { ItemRow } from './factory-store.ts'
import type { Deps } from './factory.ts'
import { runNamed } from './scripts.ts'

const RUN_MS = 30_000,
  OUT_CHARS = 2000

// The facts that the human's scripts give (factory.foreman.facts): each [scripts.run] name of the list runs in the
// project's own checkout before an advice, all at once, and its output is one fact. One that fails gives none.
export function createScriptFacts({
  config,
  db,
  down,
  logHere,
  settings,
}: Pick<Deps, 'config' | 'db' | 'logHere' | 'settings'> & { down: () => boolean }) {
  // The last run's failures by project, for its settings; a restart forgets them.
  const failed = new Map<ProjectId, FactFail[]>()
  const wanted = (project: ProjectId) => [...new Set(config(project)?.foreman?.facts)]
  // One that cannot start (no checkout, a secret that this host lacks) fails as any.
  const run = (project: ProjectId, name: string, dir: string): ReturnType<typeof runNamed> =>
    runNamed(settings, project, [name], dir, RUN_MS).catch((e: Error) => ({
      tail: '',
      failed: { name, how: e.message, out: '' },
    }))
  return {
    async facts(r: ItemRow): Promise<Quote[]> {
      const dir = db.project(r.project)?.path,
        names = wanted(r.project)
      if (!dir || !names.length) return []
      const ran = await Promise.all(names.map(async (name) => ({ name, ...(await run(r.project, name, dir)) })))
      if (down()) return []
      failed.set(
        r.project,
        ran.flatMap(({ name, failed: f }) => (f ? [{ name, late: f.code === null }] : [])),
      )
      for (const { name, failed: f } of ran) if (f) logHere(r, `the script ${name} gave the foreman no facts: ${f.how}`)
      return ran.flatMap(({ name, tail, failed: f }): Quote[] =>
        f || !tail ? [] : [{ from: 'script', id: name, text: tail.slice(-OUT_CHARS) }],
      )
    },
    // Those of the scripts that the list still has.
    fails: (project: ProjectId) => (failed.get(project) ?? []).filter((x) => wanted(project).includes(x.name)),
  }
}

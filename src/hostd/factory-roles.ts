import { type ForemanKind, type Helper, MAX_ADVISERS, type Opinion } from '../protocol.ts'
import { backendOf } from './decide.ts'
import { memoryFacts, roleCase, roleSays, roleSystem, type ForemanCase } from './factory-policy-foreman.ts'
import type { ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

// The human's helpers that the foreman asks before it advises: each reads the same case once, without tools, on its own
// dollars. An opinion acts on nothing. One that fails is kept without its words: the human sees that it is missing.
export function createRoles(cx: Deps, mods: () => Ctx) {
  const { helpers, memory } = cx
  async function one(r: ItemRow, x: Helper, c: ForemanCase, clean: <T>(v: T) => T): Promise<Opinion> {
    const who = { helper: x.id, name: x.name }
    const known = memoryFacts(memory.recall({ kind: 'helper', id: x.id }, r.project))
    const out = await backendOf(
      { agent: 'claude', model: x.model, effort: x.effort, fast: x.fast },
      mods().modelEnv(r.project, `factory: ${x.name}`),
    )
      .call(roleSystem(x), roleCase(c, clean(known)), [])
      .catch(() => null)
    if (!out) return who
    return { ...who, ...roleSays(out.text, c.open, clean), usd: out.usd }
  }
  return {
    // got: those that came before a restart, not asked for again; keep: hands on all so far as each comes.
    async opinions(
      r: ItemRow,
      kind: ForemanKind,
      c: ForemanCase,
      clean: <T>(v: T) => T,
      got: readonly Opinion[],
      keep: (xs: Opinion[]) => void,
    ): Promise<Opinion[]> {
      const all = [...got]
      await Promise.all(
        helpers
          .advisers(kind, r.project)
          .filter((x) => !got.some((y) => y.helper === x.id))
          .slice(0, MAX_ADVISERS - got.length)
          .map(async (x) => {
            const said = await one(r, x, c, clean)
            if (cx.down) return
            helpers.paid(x.id, said.usd ?? 0)
            all.push(said)
            all.sort((a, b) => a.name.localeCompare(b.name))
            keep(all)
          }),
      )
      return all
    },
  }
}

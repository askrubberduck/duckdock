// The mock's helpers on each host, by hostd's rules (hostd/helpers.ts).
import { type Helper, type HelperId, HostError, MAX_HELPERS, type ProjectId } from '../../protocol.ts'
import type { Deps, Handlers } from './index.ts'

type HelperHandlers = Pick<Handlers, `helper.${string}` & keyof Handlers>
export function createHelpers(cx: Deps) {
  const kept = new Map<string, Helper[]>()
  const of = (host: string) => kept.get(host) ?? []
  const project = (host: string, id: ProjectId) => cx.H(host).projects.some((p) => p.id === id)
  // a removed project is left out, as in hostd
  const read = (host: string, x: Helper): Helper =>
    x.projects ? { ...x, projects: x.projects.filter((id) => project(host, id)) } : x
  const handlers: HelperHandlers = {
    'helper.list': (host) => ({
      today: {},
      helpers: of(host)
        .map((x) => read(host, x))
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    }),
    'helper.put': (host, { helper: x }) => {
      const gone = x.projects?.find((id) => !project(host, id))
      if (gone) throw new HostError('absent', `no project ${gone} on this host`)
      const helper = { ...x, name: x.name.trim(), prompt: x.prompt.trim() },
        others = of(host).filter((y) => y.id !== x.id)
      if (others.some((y) => y.name.toLowerCase() === helper.name.toLowerCase()))
        throw new HostError('refused', `there is a helper named ${helper.name} already`)
      if (others.length >= MAX_HELPERS) throw new HostError('refused', `a host has at most ${MAX_HELPERS} helpers`)
      kept.set(host, [...others, helper])
      return { helper }
    },
    'helper.remove': (host, { id }) => {
      if (!of(host).some((x) => x.id === id)) throw new HostError('absent', `no helper ${id} on this host`)
      kept.set(
        host,
        of(host).filter((x) => x.id !== id),
      )
      return {}
    },
  }
  return {
    handlers,
    // The one that a new chat in the project names.
    helperAt(host: string, id: HelperId, at: ProjectId): Helper {
      const x = of(host).find((y) => y.id === id)
      if (!x || !(read(host, x).projects?.includes(at) ?? true))
        throw new HostError('absent', 'this helper does not work here')
      return x
    },
  }
}

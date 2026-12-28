// The mock's helpers on each host, by hostd's rules (hostd/helpers.ts).
import { asHelperId, asProjectId } from '../../ids.ts'
import { type Helper, type HelperId, HostError, type KitHelper, MAX_HELPERS, type ProjectId } from '../../protocol.ts'
import type { Deps, Handlers } from './index.ts'

type HelperHandlers = Pick<Handlers, `helper.${string}` & keyof Handlers>
type HelperSeed = { host: string; today: number; x: Helper }
export const EDITOR = asHelperId('5e1f0000-0000-4000-8000-000000000001')
export const SECURITY = asHelperId('5e1f0000-0000-4000-8000-000000000002')
export const PRODUCT = asHelperId('5e1f0000-0000-4000-8000-000000000003')
const one = (host: string, today: number, x: Omit<Helper, 'agent'>): HelperSeed => ({
  ...{ host, today },
  x: { agent: 'claude', ...x },
})
const kit = (file: string, name: string, prompt: string): KitHelper => ({
  ...{ kit: 'vk-base', file, name, prompt },
  sha: file.padEnd(64, '0'),
})
const KITS: KitHelper[] = [
  kit(
    'design',
    'Design',
    'Check the screen by the project’s design system: the spacing, the words on the buttons, the empty state, the error.',
  ),
  kit('texts', 'Texts', 'Check the texts.\nOne idea a sentence.\nName the one who acts.\nNo internal words.'),
]
// The running app's.
export const seedHelpers = (): HelperSeed[] => [
  one('local', 1.2, {
    id: EDITOR,
    name: 'Editor',
    prompt:
      'Write the release notes. Collect the tasks that reached the main branch after the last release. One sentence for each task, without numbers.',
    projects: [asProjectId('p1')],
    permission: 'ask',
    model: 'opus',
  }),
  one('local', 0.4, {
    id: SECURITY,
    name: 'Security',
    prompt: 'Check whether a decision opens access to data or secrets.',
    permission: 'ask',
    model: 'sonnet',
    maxUsd: 2,
    kinds: ['review', 'gate'],
  }),
  one('local', 1, {
    id: PRODUCT,
    name: 'Product',
    prompt: 'Check whether the task solves the client’s problem. Name what is missing and what can wait.',
    permission: 'auto',
    model: 'sonnet',
    maxUsd: 1,
    kinds: ['review'],
  }),
  one('local', 0, {
    id: asHelperId('5e1f0000-0000-4000-8000-000000000004'),
    name: 'Texts',
    prompt: 'Check the texts.\nOne idea a sentence.',
    projects: [asProjectId('p1')],
    permission: 'ask',
    model: 'sonnet',
    from: { kit: 'vk-base', file: 'texts', sha: '0'.repeat(64) }, // the kit changed it since
  }),
]
export function createHelpers(cx: Deps, seed: readonly HelperSeed[] = []) {
  const kept = new Map<string, Helper[]>()
  for (const { host, x } of seed) kept.set(host, [...(kept.get(host) ?? []), x])
  const of = (host: string) => kept.get(host) ?? []
  const project = (host: string, id: ProjectId) => cx.H(host).projects.some((p) => p.id === id)
  // a removed project is left out, as in hostd
  const read = (host: string, x: Helper): Helper =>
    x.projects ? { ...x, projects: x.projects.filter((id) => project(host, id)) } : x
  const handlers: HelperHandlers = {
    'helper.list': (host) => ({
      bots: Object.fromEntries(
        cx.H(host).sessions.flatMap((s) => (seed.length && s.helper === EDITOR ? [[s.id, 'telegram' as const]] : [])),
      ),
      kits: seed.some((s) => s.host === host) ? KITS : [],
      today: Object.fromEntries(seed.flatMap((s) => (s.host === host ? [[s.x.id, s.today]] : []))),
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

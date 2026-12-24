// A host's sandboxes as both frontends say them: what its engine can do, and each one with its workspace's name.
import { t } from '../i18n/index.ts'
import type { HostSettings, Result, SandboxBuild, SandboxRow } from '../protocol.ts'
import type { Role } from './look.ts'
import type { HostState } from './types.ts'

type List = Result<'sandbox.list'>
// Where the sandboxes run when it is another host.
export const engineHost = (c: HostSettings['sandbox']) => (c?.engine ? new URL(c.engine).hostname : undefined)
// install: gVisor is missing on this host itself, and duckdock can install it here.
export type EngineLook = { role: Role; text: string; hint?: string; install?: true }
export function engineLook(l: List, c: HostSettings['sandbox']): EngineLook | undefined {
  const e = l.engine,
    host = engineHost(c)
  if (!e) return undefined
  if (e.state === 'ready')
    return {
      role: 'ok',
      text: [t('sandbox.ready'), e.version && `Docker ${e.version}`, host].filter(Boolean).join(' · '),
    }
  if (e.state === 'gvisor')
    return host
      ? { role: 'warn', text: t('sandbox.gvisorThere', { host }), hint: t('sandbox.gvisorThereHint') }
      : { role: 'warn', text: t('sandbox.gvisor'), hint: t('sandbox.gvisorHint'), install: true }
  return { role: 'err', text: t('sandbox.docker', { error: e.error ?? '' }), hint: t('sandbox.dockerHint') }
}
export const sandboxWord = (s: SandboxRow['state']) => t(`sandbox.state.${s}`)
export const sandboxCount = (l: List) =>
  t('sandbox.count', { n: l.boxes.filter((b) => b.state !== 'stopped').length, max: l.max })
// Its workspace as the sidebar names it, in its project.
export const sandboxName = (b: SandboxRow, h?: Pick<HostState, 'workspaces' | 'projects'>) => {
  const w = h?.workspaces.find((x) => x.id === b.workspace),
    p = w && h?.projects.find((x) => x.id === w.projectId)
  return [p?.name, w?.label ?? w?.name ?? b.workspace].filter(Boolean).join(' / ')
}
export const buildName = (b: SandboxBuild, h?: Pick<HostState, 'projects'>) =>
  h?.projects.find((x) => x.id === b.project)?.name ?? b.project

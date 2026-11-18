import { notify } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { LAYOUTS, layoutOf, type ProjectLayout, type TrustMode, type ProjectId } from '../../protocol.ts'
import { type ProjectTrust } from '../hooks/use-trust.ts'
import { findProject } from '../nav.ts'
import { type Run, type SetPop, type Item } from './pop.ts'

// The trust popup's rows: the three modes (trusted and unsafe ask a y first), then approving the exact file; then the
// project's layout (this copy's own setting, settings.setLocal; default: by git), the picked one ✓ with the layer the
// layout in effect comes from.
export function trustItems(
  { host, project, trustV, now }: { host: string; project: ProjectId; trustV: ProjectTrust['trustV']; now: number },
  {
    call,
    run,
    setPop,
    loadTrust,
  }: { call: Client['call']; run: Run; setPop: SetPop; loadTrust: ProjectTrust['loadTrust'] },
): Item[] {
  const p = findProject(host, project)
  if (!p) return []
  const tr = trustV?.trust
  const setMode = (m: TrustMode) => () => call(host, 'project.setTrust', { project, mode: m })
  // Reload after: a refusal (file changed since shown) must show the current file, not the stale hash.
  const ask = (text: string, act: () => Promise<unknown>) =>
    setPop({ k: 'choose', text, at: now, opts: { y: () => act().finally(() => loadTrust(host, project)) } })
  const go: Record<TrustMode, () => unknown> = {
    trusted: () => p.trustMode !== 'trusted' && ask(t('confirm.trusted', { name: p.name }), setMode('trusted')),
    ask: () => run(setMode('ask')().then(() => loadTrust(host, project))),
    unsafe: () => p.trustMode !== 'unsafe' && ask(t('tui.setUnsafe', { name: p.name }), setMode('unsafe')),
  }
  const approve = () => {
    if (p.trustMode !== 'ask' || !tr?.hash || tr.state === 'trusted' || trustV?.error)
      return void notify(t('tui.nothingToApprove'))
    ask(t('tui.approveFile', { name: p.name, hash: tr.hash.slice(0, 12) }), () =>
      call(host, 'settings.trust', { project, hash: tr.hash! }),
    )
  }
  const layout = (l: ProjectLayout | null) => () =>
    run(call(host, 'settings.setLocal', { project, patch: { layout: l } }).then(() => loadTrust(host, project)))
  const from = t(`factorySettings.from.${trustV?.from?.layout ?? 'default'}`)
  return [
    ...(['trusted', 'ask', 'unsafe'] as const).map((m) => ({
      left: t(`trust.mode.${m}`),
      right: m === p.trustMode ? '✓' : '',
      run: go[m],
    })),
    {
      left: t('tui.k.approve'),
      right: tr ? `${t(`settings.project.state.${tr.state}`)}${tr.hash ? ` · ${tr.hash.slice(0, 12)}` : ''}` : '',
      run: approve,
    },
    ...[null, ...LAYOUTS].map((l) => ({
      left: `${t('menu.layout')}: ${l ? t(`layout.${l}`) : t('settings.project.layoutDefault', { layout: t(`layout.${layoutOf(p.git)}`) })}`,
      right: trustV && (trustV.local?.layout ?? null) === l ? `✓ ${from}` : '',
      run: layout(l),
    })),
  ]
}

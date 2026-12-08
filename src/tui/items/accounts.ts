import { AGENT_TRAITS } from '../../agents.ts'
import { accountsOf, billingParts, billingText, setCharge, tierText, ymd } from '../../client/accounts.ts'
import { AGENT_NAME } from '../../client/look.ts'
import { spentText } from '../../client/models.ts'
import { loadUsage } from '../../client/scope.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { AGENTS, limitModeOf, type AgentUsage, type HostSettings, type LimitMode } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Item, Run, SetPop } from './pop.ts'
import { limitRows, line } from './usage.ts'

type Usage = Record<string, AgentUsage> // by "host/agent"

// The accounts popup: each account once over every connected host, its plan, billing, hosts and limits; then refresh.
export function accountsItems(
  {
    usage,
    hosts,
    now,
    limits,
  }: {
    usage: Usage
    hosts: HostState[]
    now: number
    limits?: { dock: LimitMode; host: Record<string, HostSettings> }
  },
  {
    call,
    run,
    setPop,
    saveDock,
    reloadLimits,
  }: {
    saveDock?: (mode: LimitMode) => Promise<unknown>
    reloadLimits?: (host: string) => Promise<unknown>
    call: Client['call']
    run: Run
    setPop: SetPop
  },
): Item[] {
  const reread = (host: string, agent: (typeof AGENTS)[number]) => loadUsage(call, host, agent, true)
  const on = hosts.filter((h) => h.connected)
  const rs = on.flatMap((h) => AGENTS.map((agent) => ({ host: h.name, agent, u: usage[`${h.name}/${agent}`] ?? null })))
  const shown = rs.filter((r) => r.u && (r.u.account?.id || r.u.windows.length || r.u.credits))
  const off = hosts.filter((h) => !h.connected).map((h) => h.name)
  const rows = accountsOf(shown).flatMap(({ key, agent, u, hosts: hs, spent }) => {
    const a = u!.account
    const who = a?.name ?? a?.email ?? agent
    // The human's next charge date, on every connected host; "" drops it (the estimate again).
    const charge: Item[] =
      a?.kind === 'subscription' && a.id
        ? [
            {
              left: `  ${t('accounts.chargeSet')}`,
              right: '',
              run: () =>
                setPop({
                  k: 'rename',
                  text: t('accounts.chargeAsk', { who }),
                  q: a.billing?.next && !a.billing.estimated ? ymd(a.billing.next) : '',
                  save: (v) =>
                    /^(\d{4}-\d{2}-\d{2})?$/.test(v.trim())
                      ? setCharge({ hosts: () => hosts, call }, key, v.trim()).then(() =>
                          Promise.all(hs.map((h) => reread(h, agent))),
                        )
                      : Promise.reject(new Error(t('accounts.chargeAsk', { who }))),
                }),
            },
          ]
        : []
    const bill = a?.billing && billingParts(a.billing, now)
    const facts = [a?.tier && tierText(a.tier), a?.org, a?.role].filter(Boolean).join(' · ')
    return [
      line([agent, a?.name ?? a?.email, a?.plan].filter(Boolean).join(' · ')),
      ...(facts ? [line(facts, C.dim, '  ')] : []),
      ...(bill ? [line(billingText(bill), C.dim, '  ')] : []),
      ...(a?.billing?.estimated ? [line(t('accounts.estimate'), C.warn, '  ')] : []),
      line(t('accounts.hosts', { hosts: hs.join(', ') }), C.dim, '  '),
      ...(a?.kind === 'apiKey'
        ? [...(spent ? [line(spentText(spent).line, C.text, '  ')] : []), line(t('usage.perToken'), C.dim, '  ')]
        : limitRows(u!, now, '  ')),
      ...charge,
    ]
  })
  const loading = rs.some((r) => !r.u)
  const settings: Item[] =
    limits && saveDock && reloadLimits
      ? [
          line(t('usageLimit.title')),
          {
            left: t('usageLimit.all'),
            right: t(`usageLimit.mode.${limits.dock}`),
            keep: true,
            run: () => run(saveDock(limits.dock === 'auto' ? 'manual' : 'auto')),
          },
          ...on.flatMap(({ name }) => {
            const hs = limits.host[name]
            return hs
              ? AGENTS.map((agent): Item => {
                  const own = hs.agents?.[agent]?.limitMode
                  const resolved = t(`usageLimit.mode.${limitModeOf({ limitMode: limits.dock }, hs, agent)}`)
                  return {
                    left: `  ${AGENT_NAME[agent]} · ${name}`,
                    right: own ? resolved : `${t('settings.asAllHosts')} · ${resolved}`,
                    keep: true,
                    run: () =>
                      run(
                        call(name, 'settings.setHost', {
                          patch: {
                            agents: {
                              [agent]: { limitMode: own === 'manual' ? 'auto' : own === 'auto' ? null : 'manual' },
                            },
                          },
                        }).then(() => reloadLimits(name)),
                      ),
                  }
                })
              : []
          }),
          // Keep warm: the default for the agent's new chats on the host
          line(t('agents.keepWarm')),
          ...on.flatMap(({ name }) => {
            const hs = limits.host[name]
            return hs
              ? AGENTS.filter((a) => AGENT_TRAITS[a].keepWarm).map((agent): Item => {
                  const own = !!hs.agents?.[agent]?.keepWarm
                  return {
                    left: `  ${AGENT_NAME[agent]} · ${name}`,
                    right: t(own ? 'agents.on' : 'agents.off'),
                    keep: true,
                    run: () =>
                      run(
                        call(name, 'settings.setHost', {
                          patch: { agents: { [agent]: { keepWarm: own ? null : true } } },
                        }).then(() => reloadLimits(name)),
                      ),
                  }
                })
              : []
          }),
        ]
      : []
  return [
    ...settings,
    ...(rows.length ? rows : [line(t(loading ? 'common.loading' : 'accounts.empty'), C.dim)]),
    ...(off.length ? [line(t('accounts.offline', { hosts: off.join(', ') }), C.dim)] : []),
    {
      left: t('tui.refreshRow'),
      right: '',
      keep: true,
      run: () => run(Promise.all(rs.map(({ host, agent }) => reread(host, agent)))),
    },
  ]
}

import { AGENT_TRAITS } from '../../agents.ts'
import {
  accountsOf,
  billingParts,
  billingText,
  setCharge,
  tierText,
  type AccountEntry,
} from '../../client/agents/accounts.ts'
import { spentText } from '../../client/agents/models.ts'
import { AGENT_NAME, COMPACT_PICKS, compactAtLabel } from '../../client/look.ts'
import { loadUsage } from '../../client/scope.ts'
import type { Client, HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { isoDay } from '../../lib/time.ts'
import {
  AGENTS,
  CHANNEL_PICKS,
  limitModeOf,
  PERMISSIONS,
  type AgentKind,
  type AgentUsage,
  type DockSettings,
  type HostSettings,
  type LimitMode,
} from '../../protocol.ts'
import { C } from '../views.tsx'
import { type Cell, type Item, type Run, type SetPop } from './pop.ts'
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
    limits?: { dock: LimitMode; agents?: DockSettings['agents']; host: Record<string, HostSettings> }
  },
  {
    call,
    run,
    setPop,
    saveDock,
    reloadLimits,
  }: {
    saveDock?: (patch: DockSettings) => Promise<unknown>
    reloadLimits?: (host: string) => Promise<unknown>
    call: Client['call']
    run: Run
    setPop: SetPop
  },
): Item[] {
  const reread = (host: string, agent: (typeof AGENTS)[number]) => loadUsage(call, host, agent, true)
  const on = hosts.filter((h) => h.connected)
  const rs = on.flatMap((h) => AGENTS.map((agent) => ({ host: h.name, agent, u: usage[`${h.name}/${agent}`] ?? null })))
  const shown = rs.filter((r) => r.u && (r.u.account || r.u.windows.length || r.u.credits))
  const off = hosts.filter((h) => !h.connected).map((h) => h.name)
  const rowsOf = (es: AccountEntry[]) =>
    es.flatMap((e) => {
      const { key, agent, u, hosts: hs, spent } = e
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
                    q: a.billing?.next && !a.billing.estimated ? isoDay(a.billing.next) : '',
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
      const est = !!a?.billing?.estimated
      const billLine: Cell[] = bill ? [[`  ${billingText(bill)}`, C.dim]] : []
      if (bill && est) billLine.push([` ${t('accounts.estimateTag')}`, C.warn])
      const facts = [a?.tier && tierText(a.tier), a?.org, a?.role].filter(Boolean).join(' · ')
      return [
        line([agent, a?.name ?? a?.email, a?.plan].filter(Boolean).join(' · ')),
        ...(facts ? [line(facts, C.dim, '  ')] : []),
        ...(bill
          ? [
              {
                left: `  ${billingText(bill)}${est ? ` ${t('accounts.estimateTag')}` : ''}`,
                right: '',
                keep: true,
                lines: [billLine],
              },
            ]
          : []),
        line(t('accounts.hosts', { hosts: hs.join(', ') }), C.dim, '  '),
        ...(a?.kind === 'apiKey'
          ? [
              line(
                spent ? spentText(spent).foot + ' · ' + spentText(spent).month : t('usage.spendUnavailable'),
                spent ? C.text : C.dim,
                '  ',
              ),
              line(t('usage.perToken'), C.dim, '  '),
            ]
          : limitRows(u!, now, '  ')),
        ...charge,
      ]
    })
  const rows = rowsOf(accountsOf(shown))
  const loading = rs.some((r) => !r.u)
  // An agent's setting that every host shares and a host may have its own of; picks[0]: none set. Enter steps to the
  // next pick, a host's own starts at the first pick and goes after
  // the last to every host's again.
  const layered = <K extends 'defaultPermission' | 'channel', V extends string>(
    agent: AgentKind,
    key: K,
    picks: readonly V[],
    title: string,
    name: (v: V) => string,
  ): Item[] => {
    if (!limits || !saveDock || !reloadLimits) return []
    const at = (o: Pick<DockSettings, 'agents'> | HostSettings) => o.agents?.[agent]?.[key] as V | undefined
    const all = at({ agents: limits.agents }) ?? picks[0]!
    const next = (v: V) => picks[(picks.indexOf(v) + 1) % picks.length]!
    return [
      line(`${title} · ${AGENT_NAME[agent]}`),
      {
        left: t('settings.allHosts'),
        right: name(all),
        keep: true,
        run: () => run(saveDock({ agents: { [agent]: { [key]: next(all) === picks[0] ? null : next(all) } } })),
      },
      ...on.flatMap(({ name: host }): Item[] => {
        const hs = limits.host[host]
        if (!hs) return []
        const own = at(hs)
        return [
          {
            left: `  ${host}`,
            right: own ? name(own) : `${t('settings.asAllHosts')} · ${name(all)}`,
            keep: true,
            run: () =>
              run(
                call(host, 'settings.setHost', {
                  patch: { agents: { [agent]: { [key]: !own ? picks[0] : own === picks.at(-1) ? null : next(own) } } },
                }).then(() => reloadLimits(host)),
              ),
          },
        ]
      }),
    ]
  }
  const settings: Item[] =
    limits && saveDock && reloadLimits
      ? [
          line(t('usageLimit.title')),
          {
            left: t('usageLimit.all'),
            right: t(`usageLimit.mode.${limits.dock}`),
            keep: true,
            run: () => run(saveDock({ limitMode: limits.dock === 'auto' ? 'manual' : 'auto' })),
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
          // The default permission and the release channel (AGENT_TRAITS.channel)
          ...AGENTS.flatMap((agent) => [
            ...layered(agent, 'defaultPermission', PERMISSIONS, t('settings.agents.defaultPermission'), (p) =>
              t(`perm.${p}`),
            ),
            ...(AGENT_TRAITS[agent].channel
              ? layered(agent, 'channel', CHANNEL_PICKS, t('agents.channel'), (c) =>
                  t(`channel.${c}`, { agent: AGENT_NAME[agent] }),
                )
              : []),
          ]),
          // Auto-compact: the context size where the agent compacts on its own, from its next start
          line(t('agents.compactAt')),
          ...on.flatMap(({ name }) => {
            const hs = limits.host[name]
            return hs
              ? AGENTS.filter((a) => AGENT_TRAITS[a].compactAt).map((agent): Item => {
                  const own = hs.agents?.[agent]?.compactAt ?? '',
                    then = COMPACT_PICKS[(COMPACT_PICKS.indexOf(own) + 1) % COMPACT_PICKS.length]
                  return {
                    left: `  ${AGENT_NAME[agent]} · ${name}`,
                    right: compactAtLabel(own),
                    keep: true,
                    run: () =>
                      run(
                        call(name, 'settings.setHost', {
                          patch: { agents: { [agent]: { compactAt: then || null } } },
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

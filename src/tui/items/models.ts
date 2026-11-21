import { AGENT_TRAITS } from '../../agents.ts'
import { type Slot, same, nextEffort } from '../../client/models.ts'
import { type Client } from '../../client/types.ts'
import { t, optionName } from '../../i18n/index.ts'
import { AGENTS } from '../../protocol.ts'
import { type Loadout } from '../hooks/use-loadout.ts'
import { listing, listingOptions, offOn } from '../listing.ts'
import { type FormPop, type Cur, type Run, type Item } from './pop.ts'

// The models menu: effort and fast of the current model, then the loadout (★), then every agent's listing
// (a chat's own agent first; another agent's continues in a new chat).
export function modelItems(
  { back, cur, slots }: { back?: FormPop; cur: Cur | undefined; slots: Loadout['slots'] },
  {
    call,
    run,
    modelTarget,
    slotLabel,
    setModel,
    setOptionInForm,
  }: { call: Client['call']; run: Run } & Pick<Loadout, 'modelTarget' | 'slotLabel' | 'setModel' | 'setOptionInForm'>,
): Item[] {
  const tg = modelTarget(back)
  if (!tg) return []
  const { host, project, slot } = tg
  const off = offOn(call, host)
  const info = listing(call, host, slot.agent, project).find((m) => (slot.model ? m.id === slot.model : m.isDefault))
  const pick = (s: Slot, keep = false) => ({ run: () => setModel(s, back, keep), keep })
  const now = { ...slot, model: slot.model || info?.id || '' } // "default" resolved, so its row gets the ✓
  const fixed = back ? undefined : slot.agent
  const row = (s: Slot, star: boolean): Item => ({
    left: `${star ? '★' : ' '} ${s.agent} · ${slotLabel(host, s, project)}`,
    right: [same(s, now) && '✓', fixed && s.agent !== fixed && `→ ${t('tui.newChatRow')}`].filter(Boolean).join(' '),
    ...pick(s),
  })
  return [
    ...(info?.efforts.length || slot.effort
      ? [
          {
            left: `${t('models.effort')}: ${slot.effort || t('common.default')}`,
            right: '↻',
            ...pick({ ...slot, effort: nextEffort(info?.efforts ?? [], slot.effort ?? '') || undefined }, true),
          },
        ]
      : []),
    ...(info?.fast
      ? [
          {
            left: `${t('models.fast')}: ${slot.fast ? t('tui.on') : t('tui.off')}`,
            right: '↻',
            ...pick({ ...slot, fast: !slot.fast || undefined }, true),
          },
        ]
      : []),
    ...(!back && cur && AGENT_TRAITS[slot.agent].plan
      ? [
          {
            left: `${t('chat.plan')}: ${cur.session.plan ? t('tui.on') : t('tui.off')}`,
            right: '↻',
            keep: true,
            run: () => run(call(host, 'session.configure', { session: cur.session.id, plan: !cur.session.plan })),
          },
        ]
      : []),
    // the agent's own options, cycled like effort; "" is its default. The form's go to its opt:<id> values.
    ...(back || cur
      ? listingOptions(call, host, slot.agent, project).map((o): Item => {
          const v = (back ? back.values[`opt:${o.id}`] : cur!.session.options?.[o.id]) ?? ''
          const next = nextEffort(
            o.values.map((x) => x.id),
            v,
          )
          return {
            left: `${optionName(o)}: ${o.values.find((x) => x.id === v)?.name ?? (v || (o.default ? t('models.defaultIs', { name: o.default }) : t('common.default')))}`,
            right: '↻',
            keep: true,
            run: () =>
              back
                ? setOptionInForm(back, o.id, next)
                : run(call(host, 'session.configure', { session: cur!.session.id, options: { [o.id]: next || null } })),
          }
        })
      : []),
    ...(slots ?? []).filter((s) => s.agent === fixed || !off.includes(s.agent)).map((s) => row(s, true)),
    ...(fixed ? [fixed, ...AGENTS.filter((a) => a !== fixed)] : AGENTS)
      .filter((a) => a === fixed || !off.includes(a)) // a running chat's own agent stays: its chat goes on
      .flatMap((a) =>
        listing(call, host, a, project).map((m) =>
          row({ agent: a, model: m.id, ...(m.defaultEffort && { effort: m.defaultEffort }) }, false),
        ),
      ),
  ]
}

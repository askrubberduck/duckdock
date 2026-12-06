import { AGENT_TRAITS } from '../../agents.ts'
import { AGENT_NAME } from '../../client/look.ts'
import { type Slot, same, nextEffort } from '../../client/models.ts'
import { modelsOf, optionsOf } from '../../client/scope.ts'
import { type Client } from '../../client/types.ts'
import { t, optionName } from '../../i18n/index.ts'
import { AGENTS } from '../../protocol.ts'
import { type Loadout } from '../hooks/use-loadout.ts'
import { offOn } from '../listing.ts'
import { C } from '../views.tsx'
import { type FormPop, type Cur, type Run, type Item } from './pop.ts'

// The models menu: effort and fast of the current model, then the loadout (★), then the listings: a chat's own
// agent's, every agent's for the new-chat form and a fork before its first message (Session.agentOpen). A started
// chat's other agents: their loadout slots under "Other agents", a pick opens a new chat (handOff).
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
  const info = modelsOf(call, host, slot.agent, project).find((m) => (slot.model ? m.id === slot.model : m.isDefault))
  const pick = (s: Slot, keep = false) => ({ run: () => setModel(s, back, keep), keep })
  const now = { ...slot, model: slot.model || info?.id || '' } // "default" resolved, so its row gets the ✓
  const fixed = back || cur?.session.agentOpen ? undefined : slot.agent
  const away = fixed ? (slots ?? []).filter((s) => s.agent !== fixed && !off.includes(s.agent)) : []
  const row = (s: Slot, star: boolean): Item => ({
    id: `${star ? '★' : ''}${s.agent}\0${s.model}\0${s.effort ?? ''}\0${s.fast ? 'fast' : ''}`, // two slots of a model differ
    cur: same(s, now) || undefined,
    left: `${star ? '★' : ' '} ${AGENT_NAME[s.agent]} · ${slotLabel(host, s, project)}`,
    right: same(s, now) ? '✓' : '',
    ...pick(s),
  })
  return [
    ...(info?.efforts.length || slot.effort
      ? [
          {
            id: 'effort',
            left: `${t('models.effort')}: ${slot.effort || t('common.default')}`,
            right: '↻',
            ...pick({ ...slot, effort: nextEffort(info?.efforts ?? [], slot.effort ?? '') || undefined }, true),
          },
        ]
      : []),
    ...(info?.fast
      ? [
          {
            id: 'fast',
            left: `${t('models.fast')}: ${slot.fast ? t('tui.on') : t('tui.off')}`,
            right: '↻',
            ...pick({ ...slot, fast: !slot.fast || undefined }, true),
          },
        ]
      : []),
    ...(!back && cur && AGENT_TRAITS[slot.agent].plan
      ? [
          {
            id: 'plan',
            left: `${t('chat.plan')}: ${cur.session.plan ? t('tui.on') : t('tui.off')}`,
            right: '↻',
            keep: true,
            run: () => run(call(host, 'session.configure', { session: cur.session.id, plan: !cur.session.plan })),
          },
        ]
      : []),
    // the agent's own options, cycled like effort; "" is its default. The form's go to its opt:<id> values.
    ...(back || cur
      ? optionsOf(call, host, slot.agent, project).map((o): Item => {
          const v = (back ? back.values[`opt:${o.id}`] : cur!.session.options?.[o.id]) ?? ''
          const next = nextEffort(
            o.values.map((x) => x.id),
            v,
          )
          return {
            id: `opt:${o.id}`,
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
    ...(slots ?? []).filter((s) => (fixed ? s.agent === fixed : !off.includes(s.agent))).map((s) => row(s, true)),
    // a running chat's own agent stays though off: its chat goes on
    ...(fixed ? [fixed] : AGENTS.filter((a) => !off.includes(a))).flatMap((a) =>
      modelsOf(call, host, a, project).map((m) =>
        row({ agent: a, model: m.id, ...(m.defaultEffort && { effort: m.defaultEffort }) }, false),
      ),
    ),
    ...(away.length
      ? [
          { id: 'group/other', left: `── ${t('models.otherAgents')} ──`, right: '', fg: C.dim, keep: true },
          { id: 'group/note', left: t('models.otherAgentsNote'), right: '', fg: C.dim, keep: true },
          ...away.map((s) => ({ ...row(s, true), right: t('models.newChatHint') })),
        ]
      : []),
  ]
}

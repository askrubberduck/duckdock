import { permissionFixed, traitsOf } from '../../agents.ts'
import { agentsOn } from '../../client/agents/acp.ts'
import {
  agentWaits,
  OTHER_AGENT,
  otherAgent,
  rereadNote,
  type Slot,
  same,
  nextEffort,
} from '../../client/agents/models.ts'
import { agentName } from '../../client/look.ts'
import { configure } from '../../client/pick.ts'
import { modelsOf } from '../../client/scope.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { midTurn, PERMISSIONS } from '../../protocol.ts'
import { type Loadout } from '../hooks/use-loadout.ts'
import { C } from '../views.tsx'
import { type FormPop, type Cur, type Run, type Item } from './pop.ts'

// The models menu: effort and fast of the current model, then the loadout (★), then the listings: a chat's own
// agent's, every agent's for the new-chat form and a fork before its first message (Session.agentOpen). A started
// chat's other agents: their loadout slots under "Other agents", each saying what a pick does or why it waits.
export function modelItems(
  { back, cur, slots }: { back?: FormPop; cur: Cur | undefined; slots: Loadout['slots'] },
  {
    call,
    run,
    modelTarget,
    slotLabel,
    setModel,
  }: { call: Client['call']; run: Run } & Pick<Loadout, 'modelTarget' | 'slotLabel' | 'setModel'>,
): Item[] {
  const tg = modelTarget(back)
  if (!tg) return []
  const { host, project, slot } = tg
  const on = agentsOn(call, host)
  const info = modelsOf(call, host, slot.agent, project).find((m) => (slot.model ? m.id === slot.model : m.isDefault))
  const pick = (s: Slot, keep = false) => ({ run: () => setModel(s, back, keep), keep })
  const now = { ...slot, model: slot.model || info?.id || '' } // "default" resolved, so its row gets the ✓
  const fixed = back || cur?.session.agentOpen ? undefined : slot.agent
  const away = fixed ? (slots ?? []).filter((s) => s.agent !== fixed && on.includes(s.agent)) : []
  const other = back || !cur ? undefined : otherAgent(cur.session),
    reread = back || !cur ? undefined : rereadNote(cur.session)
  const row = (s: Slot, star: boolean): Item => ({
    id: `${star ? '★' : ''}${s.agent}\0${s.model}\0${s.effort ?? ''}\0${s.fast ? 'fast' : ''}`, // two slots of a model differ
    cur: same(s, now) || undefined,
    left: `${star ? '★' : ' '} ${agentName(s.agent)} · ${slotLabel(host, s, project)}`,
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
    ...(!back && cur && !cur.session.talk && traitsOf(slot.agent).plan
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
    ...(!back && cur && !permissionFixed(cur.session)
      ? PERMISSIONS.map((p): Item => {
          const on = cur.session.permission === p,
            late = midTurn(cur.session.status) && cur.session.permission === 'bypass'
          return {
            id: `permission/${p}`,
            left: `${t('common.permission')}: ${t(`perm.${p}`)}`,
            right: on ? '✓' : late && traitsOf(slot.agent).narrowsNextTurn ? t('perm.nextTurn') : '',
            keep: true,
            run: () => run(configure(call, host, cur.session, { permission: p })),
          }
        })
      : []),
    ...(slots ?? []).filter((s) => (fixed ? s.agent === fixed : on.includes(s.agent))).map((s) => row(s, true)),
    // a running chat's own agent stays though off: its chat goes on
    ...(fixed ? [fixed] : on).flatMap((a) =>
      modelsOf(call, host, a, project).map((m) =>
        row({ agent: a, model: m.id, ...(m.defaultEffort && { effort: m.defaultEffort }) }, false),
      ),
    ),
    ...(reread ? [{ id: 'group/reread', left: reread, right: '', fg: C.dim, keep: true }] : []),
    ...(away.length
      ? [
          { id: 'group/other', left: `── ${t('models.otherAgents')} ──`, right: '', fg: C.dim, keep: true },
          ...away.map((s) => ({
            ...row(s, true),
            ...(other && { right: t(OTHER_AGENT[other]) }),
            ...(agentWaits(other) && { fg: C.dim, keep: true, run: undefined }),
          })),
        ]
      : []),
  ]
}

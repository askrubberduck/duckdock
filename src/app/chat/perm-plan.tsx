/** @jsxImportSource react */
// The permission and plan-mode choices of a new chat, and the host settings that decide their defaults.
import { useEffect } from 'react'

import { readHost, useViewReads } from '../../client/scope.ts'
import { t } from '../../i18n/index.ts'
import {
  type AgentId,
  defaultPermissionOf,
  type PermissionMode,
  PERMISSIONS,
  type ProjectId,
  permissionsOf,
  planOn,
  type SettingsView,
} from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { usePhone } from '../phone/phone.tsx'
import { useLoad } from '../settings/kit.tsx'
import { Icon } from '../ui/icons.tsx'
import { MenuButton } from '../ui/menu.tsx'

// The host's settings and every host's (app) as the hosts domain last read them, read again when reload changes. null
// until they load.
export function useHostSettingsValue(
  call: WsClient['call'],
  host: string | undefined,
  reload: unknown,
): Pick<SettingsView, 'app' | 'host' | 'pool'> | null {
  const r = useViewReads(call, 'settings', host ? [host] : [], true)
  useEffect(() => void (host && r.read(host).catch(() => {})), [host, reload])
  return (host && r.known[host]) || null
}
// Whether the host has an approvals' reviewer (auto); null: not loaded yet.
export const hasReviewer = (v: Pick<SettingsView, 'app' | 'host'> | null) =>
  v && !!permissionsOf(v.app, v.host).reviewer
// The permission a chat gets when session.create omits it. null until the host settings load.
export const defaultPerm = (
  v: Pick<SettingsView, 'app' | 'host'> | null,
  agent: AgentId,
  unsafe: boolean,
): PermissionMode | null => (v || unsafe ? defaultPermissionOf(v?.app, v?.host, agent, unsafe) : null)
// Each permission's shield: bypass off, ask checked, auto alert.
const SHIELD = { bypass: 'shieldOff', ask: 'shieldCheck', auto: 'shieldAlert' } as const
const Shield = ({ mode }: { mode: PermissionMode | null }) => (
  <Icon
    name={mode ? SHIELD[mode] : 'shieldCheck'}
    size={12}
  />
)
// "" = omit permission; the control names what that resolves to without sending it (the design's permission button in
// the dock's foot; its menu, a row per mode with what it does). Bypass, picked or the default, shows in --warn.
export function PermChip({
  value,
  set,
  def,
  reviewer,
  nextTurn,
}: {
  value: '' | PermissionMode
  set: (v: '' | PermissionMode) => void
  def?: PermissionMode | null // undefined: none to fall back to, so no row of it
  reviewer: boolean | null // the host has an approvals' reviewer (auto); null: not known yet
  nextTurn?: boolean // an open chat's, in bypass: it asks from its next turn (AGENT_TRAITS narrowsNextTurn)
}) {
  const mode = value || (def ?? null),
    phone = usePhone()
  const blind = mode === 'auto' && reviewer === false
  const defLabel = def ? t('chat.permDefault', { mode: t(`perm.${def}`) }) : t('common.default')
  return (
    <MenuButton
      className={`btn ghost sm perm-chip${mode === 'bypass' || blind ? ' warn' : ''}`}
      title={
        mode === 'bypass'
          ? t('chat.bypassTip')
          : mode === 'auto'
            ? t(blind ? 'chat.autoNoReviewer' : 'chat.autoTip')
            : t('common.permission')
      }
      items={() => [
        ...(def === undefined
          ? []
          : [
              {
                label: defLabel,
                glyph: <Shield mode={def} />,
                aside: t('perm.fromAgent'),
                note: t('perm.noteDefault'),
                checked: !value,
                act: () => set(''),
              },
              null,
            ]),
        ...PERMISSIONS.map((p) => ({
          label: t(`perm.${p}`),
          glyph: <Shield mode={p} />,
          aside: p === 'bypass' ? t('perm.asideBypass') : p === 'auto' ? t('perm.asideAuto') : undefined,
          note: nextTurn && p !== value ? `${t('perm.nextTurn')}. ${t(`perm.note.${p}`)}` : t(`perm.note.${p}`),
          checked: value === p,
          act: () => set(p),
        })),
      ]}
    >
      <Shield mode={mode} />
      {/* a phone's foot has no room for «(default)»: its menu marks the default */}
      {mode && (value || phone) ? t(`perm.${mode}`) : defLabel}
      {' ▾'}
    </MenuButton>
  )
}
// The permission of a chat that keeps it (permissionFixed): a label with no menu.
export const PermLabel = ({ mode }: { mode: PermissionMode }) => (
  <span
    className={`perm-chip${mode === 'bypass' ? ' warn' : ''}`}
    title={t('common.permission')}
  >
    <Shield mode={mode} />
    {t(`perm.${mode}`)}
  </span>
)
// Whether a new chat of the project starts in plan mode: its effective plan setting. null until it loads.
export const usePlanDefault = (
  call: WsClient['call'],
  host: string | undefined,
  project: ProjectId | undefined,
  reload: unknown,
): boolean | null =>
  useLoad(
    () =>
      host && project
        ? readHost(call, host, 'settings', { project }).then((v) => planOn(v.effective.plan))
        : Promise.resolve(null),
    [host, project, reload],
    [host, project],
  )[0]
export type PlanPick = '' | 'on' | 'off'
export type PlanToggle = { on: boolean; set: (on: boolean) => void }
// The glyph before the text: a click flips plan mode. plan: none for an agent without one.
export const PlanGlyph = ({ plan, shell }: { plan?: PlanToggle; shell?: boolean }) => (
  <button
    type="button"
    className="prompt-glyph"
    tabIndex={-1}
    disabled={!plan || shell}
    title={shell ? t('shell.mode') : plan ? t(plan.on ? 'chat.planOff' : 'chat.planMode') : t('chat.noPlanMode')}
    onMouseDown={(e) => e.preventDefault()}
    onClick={() => plan?.set(!plan.on)}
  >
    {shell ? '!' : plan?.on ? 'P' : '›'}
  </button>
)
// The dock's "Plan" while plan mode is on (the + menu, the glyph or ⇧Tab turns it on); a click turns it off.
export const PlanBadge = ({ on, set }: PlanToggle) =>
  !on ? null : (
    <button
      type="button"
      className="link mono ink-plan"
      title={t('chat.planOff')}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => set(false)}
    >
      {t('chat.planMode')}
    </button>
  )
export const planKey = (e: React.KeyboardEvent, flip: () => void) =>
  e.key === 'Tab' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && (e.preventDefault(), flip(), true)

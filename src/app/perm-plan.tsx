/** @jsxImportSource react */
// The permission and plan-mode choices of a new chat, and the host settings that decide their defaults.
import { readHost, readSettings } from '../client/scope.ts'
import { t } from '../i18n/index.ts'
import {
  type AgentKind,
  type HostSettings,
  type PermissionMode,
  PERMISSIONS,
  type ProjectId,
  permissionsOf,
  planOn,
  type SettingsView,
} from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { useLoad } from './settings-kit.tsx'
import { Icon } from './ui/icons.tsx'
import { Chip } from './ui/menu.tsx'

// The host's settings and every host's (app), fetched again when reload changes. null until they load.
export const useHostSettingsValue = (
  call: WsClient['call'],
  host: string | undefined,
  reload: unknown,
): Pick<SettingsView, 'app' | 'host'> | null =>
  useLoad(() => (host ? readSettings(call, host) : Promise.resolve(null)), [host, reload], [host])[0]
// Whether the host has an approvals' reviewer (auto); null: not loaded yet.
export const hasReviewer = (v: Pick<SettingsView, 'app' | 'host'> | null) =>
  v && !!permissionsOf(v.app, v.host).reviewer
// The permission a chat gets when session.create omits it: "ask" in an unsafe project, else the host's
// agent setting, else bypass. null until the host settings load.
export const defaultPerm = (hs: HostSettings | null, agent: AgentKind, unsafe: boolean): PermissionMode | null =>
  unsafe ? 'ask' : hs ? (hs.agents?.[agent]?.defaultPermission ?? 'bypass') : null
// "" = omit permission; the chip names what that resolves to without sending it.
// Bypass, picked or the default, shows in --warn and says on hover what it means.
export function PermChip({
  value,
  set,
  def,
  prefix,
  reviewer,
}: {
  value: '' | PermissionMode
  set: (v: '' | PermissionMode) => void
  def: PermissionMode | null
  prefix?: string
  reviewer: boolean | null // the host has an approvals' reviewer (auto); null: not known yet
}) {
  const bypass = (value || def) === 'bypass',
    blind = (value || def) === 'auto' && reviewer === false
  return (
    <Chip
      prefix={prefix}
      value={value}
      onChange={set}
      warn={bypass || blind}
      title={
        bypass
          ? t('chat.bypassTip')
          : (value || def) === 'auto'
            ? t(blind ? 'chat.autoNoReviewer' : 'chat.autoTip')
            : undefined
      }
      options={[
        { value: '', label: def ? t('chat.permDefault', { mode: t(`perm.${def}`) }) : t('common.default') },
        ...PERMISSIONS.map((p) => ({ value: p, label: t(`perm.${p}`) })),
      ]}
    />
  )
}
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
// Shown while plan mode is on (the + menu or ⇧Tab turns it on); a click turns it off.
export const PlanBadge = ({ on, set }: PlanToggle) =>
  !on ? null : (
    <button
      className="chip on"
      title={t('chat.planOff')}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => set(false)}
    >
      <Icon
        name="listChecks"
        size={12}
      />{' '}
      {t('chat.planMode')}{' '}
      <Icon
        name="x"
        size={10}
      />
    </button>
  )
export const planKey = (e: React.KeyboardEvent, flip: () => void) =>
  e.key === 'Tab' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && (e.preventDefault(), flip(), true)

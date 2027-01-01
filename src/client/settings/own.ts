// What a host has of its own on a settings page with host rows (Git, Subchats, Permissions, Screen), named in its row.
import { t } from '../../i18n/index.ts'
import {
  agentOn,
  AGENTS,
  FORGE_TOKENS,
  FORGES,
  screenSettings,
  TOKEN_FORGES,
  type SettingsView,
} from '../../protocol.ts'
import { AGENT_NAME } from '../look.ts'
import { SPAWN_KEYS } from '../spawn.ts'
import { hostRulesOf, permOwn } from './rules-edit.ts'

export type OwnPage = 'git' | 'subchats' | 'permissions' | 'screen'
type View = Pick<SettingsView, 'app' | 'host'>

const SCREEN_KEYS = ['agents', 'browser', 'idle'] as const
// By name, as the page's rows call them; the task table and a forge's token count as one setting each.
const NAMES: Record<OwnPage, (v: View) => string[]> = {
  git: ({ host: h }) => [
    ...(h.branchPrefix ? [t('settings.project.branchPrefix')] : []),
    ...TOKEN_FORGES.filter((f) => FORGE_TOKENS[f].env.some((k) => h.env?.[k])).map((f) =>
      // without its token: what else signs in there (an organization, an email)
      t(h.env?.[FORGE_TOKENS[f].env[0]] ? 'settings.own.token' : 'settings.own.access', { forge: FORGES[f].name }),
    ),
  ],
  subchats: ({ host: h }) => [
    ...SPAWN_KEYS.filter((k) => h.spawn?.[k] !== undefined).map((k) =>
      t(k === 'maxUsd' ? 'settings.own.maxUsd' : `spawn.${k}`),
    ),
    ...(Object.keys(h.tasks ?? {}).length ? [t('settings.own.tasks')] : []),
  ],
  permissions: (v) => [
    ...AGENTS.filter((a) => agentOn(v.host, a) && v.host.agents?.[a]?.defaultPermission !== undefined).map((a) =>
      t('settings.own.mode', { agent: AGENT_NAME[a] }),
    ),
    ...permOwn(hostRulesOf(v)).map((x) => x.name),
  ],
  screen: ({ host: h }) => {
    const own = screenSettings(h.screen),
      base = screenSettings(undefined)
    return SCREEN_KEYS.filter((k) => own[k] !== base[k]).map((k) => t(`screen.set.${k}`))
  },
}
export const isOwnPage = (k: string): k is OwnPage => Object.hasOwn(NAMES, k)

// A name inside the line; a third one and the rest fold.
const SHOWN = 2
const inline = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

export interface OwnSummary {
  text: string
  own: boolean
  all?: string // every name, when the text folds some
}
export function ownSummary(page: OwnPage, v: View): OwnSummary {
  const names = NAMES[page](v).map(inline)
  // the screen has no layer of every host
  if (!names.length) return { text: t(page === 'screen' ? 'common.default' : 'perm.asAll'), own: false }
  const line = (xs: string[]) => t('settings.own.list', { list: xs.join(', ') })
  const more = names.length - SHOWN
  return more > 0
    ? { text: `${line(names.slice(0, SHOWN))} ${t('auto.f.fitsMore', { n: more })}`, own: true, all: line(names) }
    : { text: line(names), own: true }
}

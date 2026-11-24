/** @jsxImportSource react */
// The ⑂ list over a chat: its subchats with their states, its agent's subagents (Session.tasks) unless the human hid
// them (Settings › Appearance), and a new subchat.
import { subchatsOf } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { canSubchat, type Session } from '../../protocol.ts'
import { kbd } from '../keys.ts'
import type { MenuItems } from '../ui/menu.tsx'

export type SubMenuModel = { host: Pick<HostState, 'sessions'>; chat: Session; subagents: boolean }
export type SubMenuActions = { open: (s: Session) => void; create: () => void }

// ponytail: a subagent's row opens nothing yet; its panel comes with DD-229
export function subchatMenu({ host, chat, subagents }: SubMenuModel, { open, create }: SubMenuActions): MenuItems {
  const subs = subchatsOf(host, chat.id)
  const agents = subagents ? (chat.tasks ?? []).filter((x) => x.kind === 'agent') : []
  return [
    ...subs.map((s) => ({
      label: `↳ ${s.title.trim() || s.id}`,
      note: `${s.agent} · ${t(`status.${s.status}`)}`,
      act: () => open(s),
    })),
    ...(agents.length
      ? [
          null,
          { label: t('sub.agents'), disabled: true },
          ...agents.map((a) => ({
            label: `⚙ ${a.agentType ?? a.name ?? t('tasks.agent')} · «${a.description}»`,
            note: t(`tasks.${a.status}`),
            disabled: true,
          })),
        ]
      : []),
    ...(subs.length || agents.length ? [null] : []),
    { label: t('sub.new'), kbd: kbd('K'), disabled: !canSubchat(chat), act: create },
  ]
}

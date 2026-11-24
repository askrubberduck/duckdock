/** @jsxImportSource react */
// The ⑂ list over a chat: its subchats with their states, its agent's subagents (Session.tasks) unless the human hid
// them (Settings › Appearance), and a new subchat.
import { subagentRow, subchatRow } from '../../client/look.ts'
import { subchatsOf } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { canSubchat, type BgTask, type Session } from '../../protocol.ts'
import { kbd } from '../keys.ts'
import type { MenuItems } from '../ui/menu.tsx'

export type SubMenuModel = { host: Pick<HostState, 'sessions'>; chat: Session; subagents: boolean }
// show: a subagent's card in the chat, opened (its steps and report, live); cont: a subchat that continues it.
export type SubMenuActions = {
  open: (s: Session) => void
  create: () => void
  show: (a: BgTask) => void
  cont: (a: BgTask) => void
}

// A subagent's steps and report are its card's in the transcript: its row's Show opens that card, no panel of its own.
export function subchatMenu(
  { host, chat, subagents }: SubMenuModel,
  { open, create, show, cont }: SubMenuActions,
): MenuItems {
  const subs = subchatsOf(host, chat.id)
  const agents = subagents ? (chat.tasks ?? []).filter((x) => x.kind === 'agent') : []
  return [
    ...subs.map((s) => ({ ...subchatRow(s), act: () => open(s) })),
    ...(agents.length
      ? [
          null,
          { label: t('sub.agents'), disabled: true },
          ...agents.map((a) => ({
            ...subagentRow(a),
            sub: [
              { label: t('sub.show'), disabled: !a.tool, act: () => show(a) },
              { label: t('sub.continue'), disabled: !canSubchat(chat), act: () => cont(a) },
            ],
          })),
        ]
      : []),
    ...(subs.length || agents.length ? [null] : []),
    { label: t('sub.new'), kbd: kbd('K'), disabled: !canSubchat(chat), act: create },
  ]
}

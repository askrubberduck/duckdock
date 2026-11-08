/** @jsxImportSource react */
// The chat tab's menu, built from App's model and acts.
import type { Dispatch, SetStateAction } from 'react'

import { canInterrupt } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { TabActs } from '../acts/tabs.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import { kbd } from '../keys.ts'
import { links } from '../markdown.tsx'
import { type Row, run, type Client } from '../modals.tsx'
import { copy, isRemote } from '../tauri.ts'
import type { MenuItems } from '../ui/menu.tsx'

export type ChatMenuModel = { remoteBusy: Set<string> }
export type ChatMenuActions = {
  setRenaming: Dispatch<SetStateAction<string | null>>
  pinnedChat: (k: string) => boolean
  pinChat: (k: string) => void
  call: Client['call']
  pickChat: WorkspaceActs['pickChat']
  busy: ChatActs['busy']
  continueWith: ChatActs['continueWith']
  native: TabActs['native']
  remove: ChatActs['remove']
  interrupt: ChatActs['interrupt']
  remote: ChatActs['remote']
  review: ChatActs['review']
}

// A chat tab's: what acts on this chat only (the workspace's are by the crumb).
export const chatMenu = (
  { remoteBusy }: ChatMenuModel,
  {
    setRenaming,
    pinnedChat,
    pinChat,
    call,
    pickChat,
    busy,
    continueWith,
    native,
    remove,
    interrupt,
    remote,
    review,
  }: ChatMenuActions,
  r: Row,
): MenuItems =>
  isRemote
    ? [
        { label: t('cmd.interrupt'), disabled: !canInterrupt(r.key, r.session.status), act: () => interrupt(r) },
        {
          label: t('ctx.compact'),
          disabled: !r.host.connected || busy(r),
          act: () => run(call(r.host.name, 'session.compact', { session: r.session.id })),
        },
        null,
        { label: t(pinnedChat(r.key) ? 'menu.unpin' : 'menu.pin'), act: () => pinChat(r.key) },
        { label: t('menu.rename'), disabled: !r.host.connected, act: () => setRenaming(`c${r.key}`) },
        { label: t('menu.copyId'), act: () => copy(r.session.id) },
      ]
    : [
        {
          label: t('cmd.interrupt'),
          kbd: kbd('.'),
          disabled: !canInterrupt(r.key, r.session.status),
          act: () => interrupt(r),
        },
        {
          label: t('cmd.handoff'),
          disabled: busy(r),
          hint: busy(r) ? t('handoff.busy') : undefined,
          act: () => continueWith(r),
        },
        ...(r.session.reviewOf
          ? []
          : [
              {
                label: t('review.action'),
                title: t('review.tip'),
                disabled: !r.host.connected,
                act: () => review(r.host.name, r.session.workspace.id, r.session.id),
              },
            ]),
        { label: t('cmd.native'), kbd: kbd('o'), act: () => (pickChat(r.host.name, r.session), run(native(r))) },
        {
          label: t(remoteBusy.has(r.key) ? 'remote.switching' : 'remote.title'),
          checked: !!r.session.remote,
          disabled: remoteBusy.has(r.key) || !r.host.connected,
          title: t(r.session.remote ? 'remote.offTip' : 'remote.onTip'),
          act: () => remote(r),
        },
        ...(r.session.remote
          ? [
              {
                label: r.session.remote.replace(/^https:\/\//, ''),
                title: t('remote.linkTip'),
                act: () => links.open(r.session.remote!, r.host.name),
              },
            ]
          : []),
        null,
        { label: t(pinnedChat(r.key) ? 'menu.unpin' : 'menu.pin'), act: () => pinChat(r.key) },
        { label: t('menu.rename'), disabled: !r.host.connected, act: () => setRenaming(`c${r.key}`) },
        { label: t('menu.copyId'), act: () => copy(r.session.id) },
        null,
        { label: t('cmd.removeChat'), kbd: kbd('Backspace'), danger: true, act: () => remove(r) },
      ]

/** @jsxImportSource react */
// The chat tab's menu, built from App's model and acts.
import type { Dispatch, SetStateAction } from 'react'

import { traitsOf } from '../../agents.ts'
import { canInterrupt } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { AwayActs } from '../acts/away.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import type { Row } from '../app-types.ts'
import { links } from '../chat/markdown.tsx'
import { kbd } from '../keys.ts'
import { copy, isRemote } from '../tauri.ts'
import type { MenuItems } from '../ui/menu.tsx'

type ChatMenuModel = { remoteBusy: Set<string> }
export type ChatMenuActions = {
  setRenaming: Dispatch<SetStateAction<string | null>>
  pinnedChat: (k: string) => boolean
  pinChat: (k: string) => void
  pickChat: WorkspaceActs['pickChat']
  busy: ChatActs['busy']
  continueWith: ChatActs['continueWith']
  native: ChatActs['native']
  remove: ChatActs['remove']
  interrupt: ChatActs['interrupt']
  remote: ChatActs['remote']
  keepWarm: ChatActs['keepWarm']
  review: ChatActs['review']
  exportMd: ChatActs['exportMd']
  away: AwayActs
}

// A chat tab's: what acts on this chat only (the workspace's are by the crumb).
export const chatMenu = (
  { remoteBusy }: ChatMenuModel,
  {
    setRenaming,
    pinnedChat,
    pinChat,
    pickChat,
    busy,
    continueWith,
    native,
    remove,
    interrupt,
    remote,
    keepWarm,
    review,
    exportMd,
    away,
  }: ChatMenuActions,
  r: Row,
): MenuItems => [
  {
    label: t('cmd.interrupt'),
    kbd: kbd('.'),
    disabled: !canInterrupt(r.key, r.session),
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
  { label: t('export.cmd'), act: () => exportMd(r) },
  // the agent's CLI: a terminal, none on a paired device
  ...(isRemote
    ? []
    : [
        {
          label: t(r.session.status === 'released' ? 'cmd.backToChat' : 'cmd.native'),
          kbd: kbd('o'),
          act: () => (pickChat(r.host.name, r.session), native(r)),
        },
      ]),
  ...(traitsOf(r.session.agent).remote
    ? [
        {
          label: t(remoteBusy.has(r.key) ? 'remote.switching' : 'remote.title'),
          checked: !!r.session.remote,
          disabled: remoteBusy.has(r.key) || !r.host.connected,
          title: t(r.session.remote ? 'remote.offTip' : 'remote.onTip'),
          act: () => remote(r),
        },
      ]
    : []),
  ...(traitsOf(r.session.agent).keepWarm
    ? [
        {
          label: t('agents.keepWarm'),
          checked: !!r.session.keepWarm,
          disabled: !r.host.connected,
          title: t('chat.keepWarmTip'),
          act: () => keepWarm(r),
        },
      ]
    : []),
  ...(r.session.remote
    ? [
        {
          label: r.session.remote.replace(/^https:\/\//, ''),
          title: t('remote.linkTip'),
          act: () => links.host(r.session.remote!, r.host.name),
        },
      ]
    : []),
  null,
  { label: t(pinnedChat(r.key) ? 'menu.unpin' : 'menu.pin'), act: () => pinChat(r.key) },
  { label: t('menu.rename'), disabled: !r.host.connected, act: () => setRenaming(`c${r.key}`) },
  { label: t('menu.copyId'), act: () => copy(r.session.id) },
  ...away.items(r.host, away.ofChat(r.host, r.session), true),
  null,
  { label: t('cmd.removeChat'), kbd: kbd('Backspace'), danger: true, act: () => remove(r) },
]

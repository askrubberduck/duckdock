// App's acts on the chats that the human puts away (client/away.ts): the snooze menu, Done, Bring back.
import type { Dispatch, SetStateAction } from 'react'

import { awayTerms, chatsToPut, type Put, putAway, putBack } from '../../client/away.ts'
import { run } from '../../client/notices.ts'
import { chatsNeedYou } from '../../client/sidebar.ts'
import { state, wsLabel } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { canPutAway, type PullRequest, type Session, type Until, type Workspace } from '../../protocol.ts'
import type { Row, WsClient } from '../app-types.ts'
import { kbd } from '../keys.ts'
import { undoable } from '../notices.ts'
import type { SetDialog } from '../overlay.ts'
import type { Anchor, MenuItems } from '../ui/menu.tsx'
import type { WorkspaceActs } from './workspace.ts'

export type AwayDeps = {
  call: WsClient['call']
  shown: Row | undefined // the chat on the screen; none while a page or the new-chat form is in its place
  pickChat: WorkspaceActs['pickChat']
  prFor: (host: string, w: Workspace) => PullRequest | undefined
  setCtx: Dispatch<SetStateAction<{ at: Anchor; items: MenuItems } | null>>
  setDialog: SetDialog
}

export function awayActs({ call, shown, pickChat, prFor, setCtx, setDialog }: AwayDeps) {
  // until absent: done. The chat on the screen gives its place to the next one that waits; Undo brings it back there.
  const put = (p: Put, until?: Until) => {
    const mine = (id: string) => p.ss.some((s) => s.id === id),
      open = shown && shown.host.name === p.host && mine(shown.session.id) ? shown.session : undefined
    return run(
      putAway(call, p, until).then(({ said, undo }) => {
        undoable(said, () => void run(undo().then(() => open && pickChat(p.host, open))))
        const next = open && chatsNeedYou(state.hosts, p.host).find((x) => !mine(x.s.id))
        if (next) pickChat(next.h.name, next.s)
      }),
    )
  }
  const back = (host: string, s: Session) => run(putBack(call, { host, ss: [s] }))
  const terms = (p: Put): MenuItems => {
    const all = awayTerms(p.ss, p.ss[0] && prFor(p.host, p.ss[0].workspace)),
      item = (x: (typeof all)[number]) => ({ label: x.label, aside: x.hint, act: () => void put(p, x.until) })
    return [
      ...all.filter((x) => !x.event).map(item),
      null,
      ...all.filter((x) => x.event).map(item),
      { label: t('away.pick'), act: () => setDialog({ k: 'snooze', put: p }) },
    ]
  }
  const ofChat = (h: HostState, s: Session): Put => ({
    host: h.name,
    ss: canPutAway(s) ? [s] : [],
    name: s.title || s.id,
  })
  const ofWs = (h: HostState, w: Workspace): Put => ({ host: h.name, ss: chatsToPut(h, w), name: wsLabel(w) })
  return {
    put,
    back,
    ofChat,
    ofWs,
    snooze: (at: Anchor, p: Put) => setCtx({ at, items: terms(p) }),
    // The menu rows of a chat or a workspace; none for one that cannot be put away. keys: its keys act on it.
    items: (h: HostState, p: Put, keys?: boolean): MenuItems => {
      if (!p.ss.length) return []
      const off = !h.connected,
        away = p.ss.every((s) => s.away),
        done = away && p.ss.every((s) => s.away?.until === undefined)
      return [
        {
          label: t(away && !done ? 'away.change' : 'away.snooze'),
          kbd: keys ? kbd('L') : undefined,
          disabled: off,
          sub: terms(p),
        },
        ...(done
          ? []
          : [{ label: t('away.done'), kbd: keys ? kbd('D') : undefined, disabled: off, act: () => void put(p) }]),
        ...(away ? [{ label: t('away.back'), disabled: off, act: () => void run(putBack(call, p)) }] : []),
      ]
    },
  }
}
export type AwayActs = ReturnType<typeof awayActs>

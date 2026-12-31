// The automations' runs that go on in a chat, each till the chat's turn ends.
import { head } from '../../node/git.ts'
import {
  type AutomationRun,
  midTurn,
  type Session,
  type SessionId,
  settled,
  shelved,
  type WorkspaceId,
} from '../../protocol.ts'
import type { Db } from '../db.ts'
import type { Sessions } from '../sessions/sessions.ts'
import { madeSince } from './forge.ts'
import { type AutomationStore, NOTE } from './store.ts'

// workspace: made for the run; none: a chat of the human's that a message went to.
export type RunChat = { session: SessionId; workspace?: WorkspaceId }
type InChat = AutomationRun & { session: SessionId }
const inChat = (r: AutomationRun): r is InChat => !!r.session
// The rid of the message that a run sends.
const RID = 'automation:'
export const ridOf = (r: AutomationRun) => `${RID}${r.id}`
// A message that the human sent through a bot (bots/talk.ts).
export const BOT_RID = 'bot:'
export const isRunRid = (rid: string | undefined) => !!rid?.startsWith(RID)

const errorText = (e: Error) => e.message

// Archives the worktree of a chat that left nothing in it, if no human wrote there.
// same: it is at the commit that it began at, which on a PR is ahead of the base.
export async function tidy(
  { db, sessions }: { db: Db; sessions: Sessions },
  { id: session, workspace: { id } }: Session,
  same = false,
) {
  const st = await sessions.workspaceStatus({ id })
  const alone = db.inWorkspace(id).length === 1 && sessions.untouched(session) // read last: the archive clears a queue
  if (alone && st.dirty === 0 && (st.ahead === 0 || same)) await sessions.workspaceArchive({ id }) // refused while the human's work runs in it
}

export function createRunChats(o: {
  db: Db
  sessions: Sessions
  store: AutomationStore
  stopped: () => boolean
  answer: (r: AutomationRun, text: string) => Promise<void> // a run's last words, for the human's reply
  ended: () => void // a run did, and its slot is free
}) {
  const { db, sessions, store } = o
  const chats = new Map<number, InChat>(), // by the run's id
    ending = new Set<number>() // those it closes
  for (const r of store.active()) if (inChat(r)) chats.set(r.id, r)

  // The run goes on as long as the chat's turn.
  function follow(r: AutomationRun, x: RunChat) {
    if (o.stopped()) return
    store.set(r.id, { state: 'running', ...x })
    const running: InChat = { ...r, state: 'running', ...x }
    chats.set(r.id, running)
    queueMicrotask(() => void settle(running)) // its turn may have ended before the row had it
  }
  // Ends a chat's run once its turn did (what the human's own chat has in the background is not the run's), or once the
  // human put the chat away. Its worktree is archived if the work left nothing in it and the human nothing in the chat;
  // a failed one stays in sight.
  async function settle(r: InChat) {
    const id = r.session,
      s = db.get(id)
    if (!chats.has(r.id) || o.stopped() || ending.has(r.id)) return
    const away = !s || shelved(s)
    if (!away && (!settled(s.status) || (r.workspace && sessions.bgOf(id)) || db.alarm(id) || db.sessionOpts(id).limit))
      return
    const end = db.lastEvent(id, 'turn_end')?.seq ?? 0,
      error = db.lastEvent(id, 'error'),
      said = db.lastEvent(id, 'user')?.seq ?? 0
    if (!away && (Math.max(end, error?.seq ?? 0) <= said || db.queued(id).some((q) => q.rid === ridOf(r)))) return
    ending.add(r.id)
    const failed = !away && (s.status === 'error' || (error?.seq ?? 0) > end || sessions.turnFailed(id, end)),
      text = failed ? error?.message : db.lastEvent(id, 'assistant_text')?.text
    const began = store.began(r.id),
      at = s && began ? await head(s.workspace.dir) : null
    if (at && at !== began && (await madeSince(s!.workspace.dir, began!)).includes(at)) store.set(r.id, { head: at })
    const unsaid = !away && !failed && text ? await o.answer(r, text).then(() => '', errorText) : ''
    if (!away && !failed && s.workspace.mode === 'worktree' && s.workspace.id === r.workspace)
      await tidy(o, s, !!at && at === began).catch((e: Error) =>
        console.error(`duckdock hostd: automation: ${e.message}`),
      ) // it stays
    if (o.stopped()) return
    const note = [unsaid, text].filter(Boolean).join('\n\n').slice(0, NOTE)
    store.set(r.id, { state: failed || unsaid ? 'error' : 'ok', note: note || null, ended: Date.now() })
    chats.delete(r.id)
    ending.delete(r.id)
    o.ended()
  }

  return {
    follow,
    // A chat that waits for the human or for its agent's limit holds no slot, else two of them would stop every
    // automation of the host. Nor does a chat of the human's that a message went to.
    working: () => [...chats.values()].filter((r) => r.workspace && db.get(r.session)?.status === 'working').length,
    look() {
      for (const r of chats.values()) void settle(r)
    },
    // A session's row as it goes out. A chat that waits or ends frees a slot.
    onSession(s: Session) {
      if (midTurn(s.status)) return
      for (const r of chats.values()) if (r.session === s.id) void settle(r)
    },
  }
}

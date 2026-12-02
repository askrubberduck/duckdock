/** @jsxImportSource react */
// A file's comment threads under it (artifacts.html step 5): each an AskCard with its quote, its notes and Reply and
// Resolve; the resolved ones folded below. A note goes to the thread's chat (artifact.comment); the agent answers with
// artifact_reply. LineThreadCard is the one card of a thread on lines too (diff.tsx).
import { type ReactNode, useState } from 'react'

import { waitsAgent } from '../client/artifacts.ts'
import type { LineThread } from '../client/line-threads.ts'
import { ago } from '../client/store.ts'
import { t, tn } from '../i18n/index.ts'
import type { ArtifactThread } from '../protocol.ts'
import { AskCard } from './chat-cards.tsx'
import { Markdown } from './markdown.tsx'
import { ReplyBox } from './sel-pop.tsx'

export type ThreadActs = {
  note: (thread: string, text: string) => Promise<boolean> // true once its chat took it
  resolve: (thread: string, open: boolean) => unknown
}

// A thread's card: its notes and a button for each act that its source gives (Reply, Resolve or Reopen, Edit, Remove).
// quote: the reply box's. An edit starts from the last note. editing: it opens with the edit box (a chip's click).
export function LineThreadCard({
  th,
  head,
  aside,
  quote,
  editing,
}: {
  th: Pick<LineThread, 'state' | 'notes' | 'acts'>
  head: ReactNode
  aside: ReactNode
  quote: string
  editing?: boolean
}) {
  const [box, setBox] = useState<'reply' | 'edit' | null>(editing && th.acts.edit ? 'edit' : null)
  const { reply, resolve, edit, drop } = th.acts
  const open = th.state !== 'resolved'
  const send = box === 'reply' ? reply : box === 'edit' && edit ? async (text: string) => (edit(text), true) : undefined
  return (
    <AskCard
      className="art-thread"
      done={!open}
      head={head}
      aside={aside}
      foot={
        <>
          {reply && (
            <button
              className="sm"
              onClick={() => setBox('reply')}
            >
              {t('chat.reply')}
            </button>
          )}
          {resolve && (
            <button
              className="sm"
              onClick={() => resolve(!open)}
            >
              {t(open ? 'thread.resolve' : 'thread.reopen')}
            </button>
          )}
          {edit && (
            <button
              className="sm"
              onClick={() => setBox('edit')}
            >
              {t('msg.edit')}
            </button>
          )}
          {drop && (
            <button
              className="sm"
              onClick={drop}
            >
              {t('common.remove')}
            </button>
          )}
        </>
      }
    >
      {th.notes.map((n, i) => (
        <div
          key={i}
          className="small"
        >
          <b>{n.by}</b>
          {n.at !== undefined && (
            <>
              {' '}
              <span className="dim">{ago(Date.now() - n.at)}</span>
            </>
          )}
          <Markdown text={n.text} />
        </div>
      ))}
      {send && (
        <ReplyBox
          key={box}
          quote={quote}
          send={send}
          close={() => setBox(null)}
          style={{ position: 'relative', width: 'auto' }}
          init={box === 'edit' ? th.notes.at(-1)?.text : undefined}
        />
      )}
    </AskCard>
  )
}

// An artifact's thread as a card: its quote (none: the whole file), its state, notes by the human or the agent.
function Thread({ th, acts }: { th: ArtifactThread; acts: ThreadActs }) {
  const open = th.state === 'open'
  return (
    <LineThreadCard
      th={{
        state: th.state,
        notes: th.notes.map((n) => ({
          by: t(n.by === 'human' ? 'thread.you' : 'thread.agent'),
          text: n.text,
          at: n.at,
        })),
        acts: { reply: (text) => acts.note(th.id, text), resolve: (o) => acts.resolve(th.id, o) },
      }}
      head={<span className="trunc">{th.quote ? `«${th.quote.split('\n')[0]}»` : t('thread.wholeFile')}</span>}
      aside={
        <span className="dim small">
          {open ? t(waitsAgent(th) ? 'thread.waits' : 'thread.open') : t('thread.resolved')}
        </span>
      }
      quote={th.quote ?? th.path}
    />
  )
}

export function Threads({ list, acts }: { list: ArtifactThread[]; acts: ThreadActs }) {
  if (!list.length) return null
  const open = list.filter((x) => x.state === 'open'),
    done = list.filter((x) => x.state !== 'open')
  return (
    <div className="art-threads">
      <div className="dim small">{tn('thread.count', open.length)}</div>
      {open.map((th) => (
        <Thread
          key={th.id}
          th={th}
          acts={acts}
        />
      ))}
      {done.length > 0 && (
        <details className="small">
          <summary className="dim">{t('thread.resolvedN', { n: done.length })}</summary>
          {done.map((th) => (
            <Thread
              key={th.id}
              th={th}
              acts={acts}
            />
          ))}
        </details>
      )}
    </div>
  )
}

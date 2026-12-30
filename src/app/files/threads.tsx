/** @jsxImportSource react */
// A file's comment threads beside it (artifacts-threads.html): a card each with its quote, its notes and Reply and
// Resolve; the resolved ones folded below. A note goes to the thread's chat (artifact.comment); the agent answers with
// artifact_reply. LineThreadCard is the one card of a thread on lines too (files/diff.tsx).
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { callable, noteBy, waitsAgent } from '../../client/artifacts.ts'
import type { MentionSrc } from '../../client/chat/complete.ts'
import type { LineThread } from '../../client/factory/line-threads.ts'
import { ago } from '../../client/store.ts'
import { t, tn } from '../../i18n/index.ts'
import type { ArtifactThread } from '../../protocol.ts'
import { Markdown } from '../chat/markdown.tsx'
import { ReplyBox } from '../chat/sel-pop.tsx'
import type { Mark } from '../screen/pins.tsx'

type ThreadActs = {
  note: (thread: string, text: string) => Promise<boolean> // true once its chat took it
  resolve: (thread: string, open: boolean) => unknown
}

// A thread's card (system.css .th-card): its quote, its first note, the replies under a rule, then its state and a
// button for each act that its source gives (Reply, Resolve or Reopen, Edit, Remove). quote: the reply box's. An edit
// starts from the last note. editing: it opens with the edit box (a chip's click).
export function LineThreadCard({
  th,
  head,
  aside,
  shot,
  chats,
  quote,
  editing,
}: {
  th: Pick<LineThread, 'state' | 'notes' | 'acts'>
  head: ReactNode
  aside: ReactNode
  shot?: ReactNode // the place as it was
  chats?: MentionSrc['chats'] // that an @<name> in a reply calls
  quote: string
  editing?: boolean
}) {
  const [box, setBox] = useState<'reply' | 'edit' | null>(editing && th.acts.edit ? 'edit' : null)
  const { reply, resolve, edit, drop } = th.acts
  const open = th.state !== 'resolved'
  const send = box === 'reply' ? reply : box === 'edit' && edit ? async (text: string) => (edit(text), true) : undefined
  const note = (n: (typeof th.notes)[number]) => (
    <>
      <div className="xs">
        <b>{n.by}</b>
        {n.at !== undefined && (
          <>
            {' '}
            <span className="meta">{ago(Date.now() - n.at)}</span>
          </>
        )}
      </div>
      <div className="xs">
        <Markdown text={n.text} />
      </div>
    </>
  )
  return (
    <div
      className={`th-card art-thread${open ? '' : ' done'}`}
      role="region"
      aria-label={quote}
    >
      <div className="th-quote">{head}</div>
      {th.notes.slice(0, 1).map((n, i) => (
        <div key={i}>{note(n)}</div>
      ))}
      {th.notes.slice(1).map((n, i) => (
        <div
          key={i}
          className="th-reply"
        >
          {note(n)}
        </div>
      ))}
      {shot}
      {send ? (
        <ReplyBox
          key={box}
          quote={quote}
          send={send}
          chats={chats}
          close={() => setBox(null)}
          style={{ position: 'relative', width: 'auto' }}
          init={box === 'edit' ? th.notes.at(-1)?.text : undefined}
        />
      ) : (
        <div className="spread">
          <span className="hrow">{aside}</span>
          <span className="hrow">
            {reply && (
              <button
                className="btn ghost sm"
                onClick={() => setBox('reply')}
              >
                {t('chat.reply')}
              </button>
            )}
            {edit && (
              <button
                className="btn ghost sm"
                onClick={() => setBox('edit')}
              >
                {t('msg.edit')}
              </button>
            )}
            {drop && (
              <button
                className="btn ghost sm"
                onClick={drop}
              >
                {t('common.remove')}
              </button>
            )}
            {resolve && (
              <button
                className="btn sm"
                onClick={() => resolve(!open)}
              >
                {t(open ? 'thread.resolve' : 'thread.reopen')}
              </button>
            )}
          </span>
        </div>
      )}
    </div>
  )
}

// A page's thread has a pin on the screen (screen/pins.tsx): its mark on the card too, and the picture taken then. focus:
// its pin was clicked (n: each click's own).
type PageThreads = {
  marks: Map<string, Mark>
  shot: (th: ArtifactThread) => ReactNode
  focus?: { id: string; n: number }
}

// An artifact's thread as a card: its quote (none: the whole file), its state, notes by the human or the agent.
function Thread({ th, acts, page }: { th: ArtifactThread; acts: ThreadActs; page?: PageThreads }) {
  const open = th.state === 'open',
    mark = page?.marks.get(th.id),
    el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (page?.focus?.id === th.id) el.current?.scrollIntoView({ block: 'nearest' })
  }, [page?.focus])
  const head = th.quote ? `«${th.quote.split('\n')[0]}»` : t('thread.wholeFile')
  return (
    <div
      ref={el}
      className={page?.focus?.id === th.id ? 'th-on' : undefined}
    >
      <LineThreadCard
        th={{
          state: th.state,
          notes: th.notes.map((n) => ({
            by: noteBy(n, th),
            text: n.text,
            at: n.at,
          })),
          acts: { reply: (text) => acts.note(th.id, text), resolve: (o) => acts.resolve(th.id, o) },
        }}
        head={
          mark ? (
            <>
              <span className={`screen-pin ${mark.tone}`}>{mark.n}</span> {th.quote?.split('\n')[0]}
            </>
          ) : (
            head
          )
        }
        chats={callable(th.session)}
        shot={th.shot && page?.shot(th)}
        aside={
          <span className="meta">
            {mark?.gone ? (
              <span className="warn">{t('screen.gone')}</span>
            ) : open ? (
              t(waitsAgent(th) ? 'thread.waits' : 'thread.open')
            ) : (
              t('thread.resolved')
            )}
          </span>
        }
        quote={th.quote?.split('\n')[0] ?? th.path}
      />
    </div>
  )
}

// The threads panel beside the file (artifacts-threads.html): its open count and resolved count, the open cards, the
// resolved ones folded below.
export function Threads({ list, acts, page }: { list: ArtifactThread[]; acts: ThreadActs; page?: PageThreads }) {
  if (!list.length) return null
  const open = list.filter((x) => x.state === 'open'),
    done = list.filter((x) => x.state !== 'open')
  return (
    <aside className="inspector art-threads">
      <div className="panel-head">
        <b className="xs">{tn('thread.count', open.length)}</b>
        {done.length > 0 && <span className="meta">{t('thread.resolvedN', { n: done.length })}</span>}
      </div>
      <div className="th-list">
        {open.map((th) => (
          <Thread
            key={th.id}
            th={th}
            acts={acts}
            page={page}
          />
        ))}
        {done.length > 0 && (
          <details>
            <summary className="xs muted">{t('thread.resolvedN', { n: done.length })}</summary>
            {done.map((th) => (
              <Thread
                key={th.id}
                th={th}
                acts={acts}
                page={page}
              />
            ))}
          </details>
        )}
      </div>
    </aside>
  )
}

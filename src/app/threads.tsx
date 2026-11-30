/** @jsxImportSource react */
// A file's comment threads under it (artifacts.html step 5): each an AskCard with its quote, its notes and Reply and
// Resolve; the resolved ones folded below. A note goes to the thread's chat (artifact.comment); the agent answers with
// artifact_reply.
import { useState } from 'react'

import { waitsAgent } from '../client/artifacts.ts'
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

function Thread({ th, acts }: { th: ArtifactThread; acts: ThreadActs }) {
  const [replying, setReplying] = useState(false)
  const open = th.state === 'open'
  return (
    <AskCard
      className="art-thread"
      done={!open}
      head={<span className="trunc">{th.quote ? `«${th.quote.split('\n')[0]}»` : t('thread.wholeFile')}</span>}
      aside={
        <span className="dim small">
          {open ? t(waitsAgent(th) ? 'thread.waits' : 'thread.open') : t('thread.resolved')}
        </span>
      }
      foot={
        <>
          <button
            className="sm"
            onClick={() => setReplying(true)}
          >
            {t('chat.reply')}
          </button>
          <button
            className="sm"
            onClick={() => acts.resolve(th.id, !open)}
          >
            {t(open ? 'thread.resolve' : 'thread.reopen')}
          </button>
        </>
      }
    >
      {th.notes.map((n, i) => (
        <div
          key={i}
          className="small"
        >
          <b>{t(n.by === 'human' ? 'thread.you' : 'thread.agent')}</b>{' '}
          <span className="dim">{ago(Date.now() - n.at)}</span>
          <Markdown text={n.text} />
        </div>
      ))}
      {replying && (
        <ReplyBox
          quote={th.quote ?? th.path}
          send={(text) => acts.note(th.id, text)}
          close={() => setReplying(false)}
          style={{ position: 'relative', width: 'auto' }}
        />
      )}
    </AskCard>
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

import { t } from '../../i18n/index.ts'
// A PR's review thread as a line thread (line-threads.ts): a card in the PR tab's activity and on its line in All
// changes. An outdated thread has no line: the activity shows it, the diff does not (prLineThreads). A comment on a
// removed line: its hunk (GitHub's, up to that line) ends with a "-" line, and line is the old file's.
import { type ForgeInfo, forgeCan, type PrDetail, type PrThread } from '../../protocol.ts'
import type { LineThread } from '../line-threads.ts'

type PrThreadActs = {
  reply: (thread: string, body: string) => Promise<boolean> // true once the forge took it
  resolve: (thread: string, resolved: boolean) => unknown
}

// forge: the project's; a forge without threads or resolve (forgeCan) gets no Reply or no Resolve.
export const prLineThread = (x: PrThread, acts: PrThreadActs, forge?: ForgeInfo): LineThread => ({
  id: x.id,
  path: x.path,
  range: {
    start: x.line ?? 0,
    end: x.line ?? 0,
    ...(x.hunk.split('\n').at(-1)?.startsWith('-') && { side: 'deletions' as const }),
  },
  state: x.resolved ? 'resolved' : 'open',
  notes: x.comments.map((c) => ({ by: c.author, text: c.body, at: Date.parse(c.at) })),
  acts: {
    ...(forgeCan(forge, 'pr.reply') && { reply: (body: string) => acts.reply(x.id, body) }),
    ...(forgeCan(forge, 'pr.resolve') && { resolve: (open: boolean) => acts.resolve(x.id, !open) }),
  },
})

// The threads on lines of the PR's diff.
export const prLineThreads = (v: Pick<PrDetail, 'threads'>, acts: PrThreadActs, forge?: ForgeInfo): LineThread[] =>
  v.threads.filter((x) => x.line !== undefined).map((x) => prLineThread(x, acts, forge))

// Review threads as one message to the agent: each one's place, author and first comment.
export const threadsText = (n: number, xs: PrThread[]) =>
  xs
    .flatMap((x) => {
      const c = x.comments[0]
      return c ? [t('pr.threadMsg', { n, at: threadAt(x), who: c.author, body: c.body })] : []
    })
    .join('\n\n')
export const threadAt = (x: PrThread) => (x.line ? `${x.path}:${x.line}` : x.path)

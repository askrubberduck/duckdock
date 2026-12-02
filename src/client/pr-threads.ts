// A PR's review thread as a line thread (line-threads.ts): a card in the PR tab's activity and on its line in All
// changes. An outdated thread has no line: the activity shows it, the diff does not (prLineThreads). A comment on a
// removed line: its hunk (GitHub's, up to that line) ends with a "-" line, and line is the old file's.
import type { PrDetail, PrThread } from '../protocol.ts'
import type { LineThread } from './line-threads.ts'

export type PrThreadActs = {
  reply: (thread: string, body: string) => Promise<boolean> // true once GitHub took it
  resolve: (thread: string, resolved: boolean) => unknown
}

export const prLineThread = (x: PrThread, acts: PrThreadActs): LineThread => ({
  id: x.id,
  path: x.path,
  range: {
    start: x.line ?? 0,
    end: x.line ?? 0,
    ...(x.hunk.split('\n').at(-1)?.startsWith('-') && { side: 'deletions' as const }),
  },
  state: x.resolved ? 'resolved' : 'open',
  notes: x.comments.map((c) => ({ by: c.author, text: c.body, at: Date.parse(c.at) })),
  acts: { reply: (body) => acts.reply(x.id, body), resolve: (open) => acts.resolve(x.id, !open) },
})

// The threads on lines of the PR's diff.
export const prLineThreads = (v: Pick<PrDetail, 'threads'>, acts: PrThreadActs): LineThread[] =>
  v.threads.filter((x) => x.line !== undefined).map((x) => prLineThread(x, acts))

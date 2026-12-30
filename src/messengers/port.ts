// A messenger's port: what duckdock needs of one, the same of each. Implemented in slack.ts, discord.ts and telegram.ts,
// listed in bots.ts, used by hostd/bots/mail.ts alone.
import type { z } from 'zod'

// thread: the message that a dialog hangs on. by: how the human goes on there: writes in its thread, mentions the bot in
// it, or replies to a message of the dialog, where the messenger has no threads. thread '': the message begins one.
export type Place = { channel: string; thread: string; by: 'write' | 'mention' | 'reply' }
// What came in. id: the same each time the messenger delivers it again. dm: in the bot's own channel with user. to: the
// message that it goes on from, where the messenger does not tell the dialog's place: the mail finds it by that id. code:
// it carries the link's code and is never a task. A port drops what bots wrote, edits, and what the bot was not told.
export type Inbound = { id: string; user: string; at: number; place: Place; dm: boolean } & (
  | { kind: 'message'; text: string; to?: string; files?: true; code?: true }
  | { kind: 'press'; message: string; button: string } // message: the id that send gave
)
export type Button = { id: string; label: string; look?: 'yes' | 'no' }
// From the top down. text: Markdown. code: shown to the letter, whatever it holds. note: small and plain.
export type Outbound = { text?: string; code?: string; note?: string; buttons?: Button[] }

// token: the messenger refuses the tokens. message: it refuses this message, and would again. later: a limit (afterMs)
// or no answer; unsure: the message may be there all the same.
export class BotError extends Error {
  readonly kind: 'token' | 'message' | 'later'
  readonly afterMs?: number
  readonly unsure: boolean
  constructor(kind: BotError['kind'], message: string, o: { afterMs?: number; unsure?: boolean } = {}) {
    super(message)
    this.kind = kind
    this.afterMs = o.afterMs
    this.unsure = o.unsure ?? false
  }
}

export const ANSWER_MS = 20_000
// One request of a port. The token goes nowhere else: no redirect is followed. j: the answer's JSON, null if it is none.
// fail: the error of a request that may have worked all the same. as: the answer in its shape. clean: takes a secret out
// of an error's text.
export async function ask(what: string, url: string, init: RequestInit, clean = (s: string) => s) {
  const fail = (why: string) => new BotError('later', `${what}: ${clean(why)}`, { unsure: true })
  const r = await fetch(url, { signal: AbortSignal.timeout(ANSWER_MS), ...init, redirect: 'error' }).catch(
    (e: Error) => {
      throw fail(e.message)
    },
  )
  const j: unknown = await r.json().catch(() => null)
  const as = <S extends z.ZodType>(schema: S, x = j): z.infer<S> => {
    const got = schema.safeParse(x)
    if (!got.success) throw new BotError('message', `${what}: an answer of another shape`)
    return got.data
  }
  return { r, j, fail, as }
}

export interface BotPort {
  readonly maxText: number // characters of a message's text
  readonly maxCode: number // and of its code
  // Whose the tokens are. Refuses if any of them does not work.
  who(): Promise<{ id: string; name: string; space?: string }>
  // Listens till signal, or throws when the connection is lost: its caller runs it again. accept returns once the event
  // is on the disk, and only then the messenger is told that it came. live: connected, each time anew.
  // anew: what the messenger holds from before now is dropped, where it does not tell when the human did it.
  run(o: { signal: AbortSignal; anew: boolean; accept(e: Inbound): void; live(): void }): Promise<void>
  // What came in the bot's channel with the human and in these threads since then, as far as the messenger tells.
  missed(o: { dm: string; threads: string[]; since: number }): Promise<Inbound[]>
  send(place: Place, m: Outbound): Promise<string> // its id
  edit(place: Place, id: string, m: Outbound): Promise<void>
}

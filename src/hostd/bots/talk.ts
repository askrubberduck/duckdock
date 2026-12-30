// The bots' conversations in a messenger: one account speaks for all of them, and each message says which bot wrote it.
// What it shows is read from the chats' own logs and laid in the messenger's mail, so what a restart or a lost connection
// cuts short is laid there again.
import { namesHint, trimDollars } from '../../client/look.ts'
import { langOf, locale, type MsgKey, t } from '../../i18n/index.ts'
import { Duration } from '../../lib/time.ts'
import type { Inbound, Outbound, Place } from '../../messengers/port.ts'
import {
  BOT_KINDS,
  type BotKind,
  type Helper,
  type HelperId,
  hasJob,
  isSilent,
  midTurn,
  type Session,
  type SessionEvent,
  type SessionId,
} from '../../protocol.ts'
import { BOT_RID } from '../automation/chats.ts'
import type { Db } from '../db.ts'
import { type Bind, table } from '../schema.ts'
import { human } from '../sessions/approval-review.ts'
import type { Sessions } from '../sessions/sessions.ts'
import { type AskEnd, type AskEvent, askDone, askOut, plainQuestion } from './asks.ts'
import { createBotCards, type LineCards } from './cards.ts'
import type { BotChats } from './chats.ts'
import { createBotForeman, type LineTalk, plain } from './foreman.ts'
import type { createHelpers } from './helpers.ts'
import type { BotMail } from './mail.ts'
import { spokenTo } from './names.ts'

const PIECES = 3 // the messages that a long answer takes at most
const SIGN = 250 // characters left for who wrote it

type Message = Extract<Inbound, { kind: 'message' }>
// Whose words the talk's turn answers. there: the human's in duckdock, which stay there; here: theirs from a messenger;
// self: a task's end or the bot's own time.
const BY = { there: 0, here: 1, self: 2 } as const
type By = (typeof BY)[keyof typeof BY]
type Row = {
  kind: BotKind
  helper: HelperId
  session: SessionId
  place: string | null // where the human last wrote to it
  at: number // and when
  seen: number // the talk's log up to here is told
  by: By
}

// A long text in pieces of at most max characters, cut at a line's end where there is one. A code block that a cut goes
// through ends before it and begins again after it.
function pieces(text: string, max: number): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > max) {
    const room = max - 8, // for the fence that the cut adds
      line = rest.lastIndexOf('\n', room),
      at = line > room / 2 ? line : room,
      head = rest.slice(0, at),
      fence = [...head.matchAll(/^ {0,3}(```+|~~~+)(.*)$/gm)].reduce<string | null>(
        (open, m) =>
          open === null ? m[0].trim() : m[1]!.startsWith(open.match(/^(`+|~+)/)![0]) && !m[2]!.trim() ? null : open,
        null,
      )
    const mark = fence?.match(/^(`+|~+)/)![0]
    out.push(mark ? `${head}\n${mark}` : head)
    rest = `${fence && fence.length < max / 4 ? `${fence}\n` : mark ? `${mark}\n` : ''}${rest.slice(at).replace(/^\n/, '')}`
  }
  return [...out, rest]
}

export function createBotTalk(o: {
  db: Db
  mail: BotMail
  sessions: Sessions
  redact: (s: string) => string
  helpers: Pick<ReturnType<typeof createHelpers>, 'on' | 'all' | 'get' | 'spent' | 'state'>
  chats: Pick<BotChats, 'talk' | 'talkOf' | 'tasksOf'>
  line: LineTalk
  cards: LineCards
}) {
  const { mail, sessions, helpers, chats } = o,
    db = o.db.raw
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS bot_talks (
      kind TEXT NOT NULL,
      helper TEXT NOT NULL,
      session TEXT NOT NULL,
      place TEXT,
      at INTEGER NOT NULL DEFAULT 0,
      seen INTEGER NOT NULL,
      by INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (kind, helper)
    )
  `,
  )
  // Whom the human wrote to in each place: words there with no name go to that bot.
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS bot_places (
      kind TEXT NOT NULL,
      place TEXT NOT NULL,
      helper TEXT NOT NULL,
      PRIMARY KEY (kind, place)
    )
  `,
  )
  // Of the talk as it is now: what was said before the messenger knew of it stays in duckdock.
  function rowOf(kind: BotKind, helper: HelperId, s: Session): Row {
    const was = db.query<Row, Bind>('SELECT * FROM bot_talks WHERE kind = ? AND helper = ?').get(kind, helper)
    if (was?.session === s.id) return was
    db.query(`
      INSERT INTO bot_talks (kind, helper, session, seen) VALUES (?1, ?2, ?3, ?4)
      ON CONFLICT (kind, helper) DO UPDATE SET session = ?3, seen = ?4, by = 0
    `).run(kind, helper, s.id, s.lastSeq)
    return {
      ...{ kind, helper, session: s.id, seen: s.lastSeq, by: BY.there },
      place: was?.place ?? null,
      at: was?.at ?? 0,
    }
  }
  const bots = () => (helpers.on() ? helpers.all().filter(hasJob) : [])
  const say = (kind: BotKind, k: MsgKey, vars?: Record<string, string | number>) =>
    t(k, vars, langOf(mail.langOf(kind)))
  const clock = (kind: BotKind, ms: number) =>
    new Date(ms).toLocaleTimeString(langOf(mail.langOf(kind)) === 'ru' ? 'ru' : locale(), {
      hour: '2-digit',
      minute: '2-digit',
    })
  // An answer to one message, beside the talks.
  const reply = (kind: BotKind, e: Inbound, m: Outbound) => mail.put(kind, `re:${e.id}`, e.place, m)
  const may = (kind: BotKind) => (helpers.on() ? mail.owner(kind) : undefined)
  const foreman = createBotForeman({ db, mail, line: o.line, say, clock, approve: (kind) => !!may(kind)?.approve })
  const cards = createBotCards({
    ...{ db, mail, line: o.cards, say, clock },
    on: (kind) => !!may(kind)?.foreman,
    kinds: () => BOT_KINDS.filter(mail.on),
  })

  // What the bots wrote ----------------------------------------------------------------------------------------------
  const signed = (x: Helper, text: string, task?: Session) =>
    `**${[x.name, task?.title]
      .map((y) => y && plain(y).slice(0, 100))
      .filter(Boolean)
      .join(' · ')}**\n\n${text}`
  // The talk's log since what is told, a message for each turn's last words.
  function show(kind: BotKind, x: Helper, s: Session) {
    const r = rowOf(kind, x.id, s),
      quiet = !!helpers.state(x.id).quiet
    let { by, seen } = r,
      turn: { seq: number; at: number; text: string; error: string } | null = null,
      last = seen
    const finish = (n: NonNullable<typeof turn>) => {
      const text = n.error || n.text
      if (by === BY.there || (by === BY.self && quiet) || !text || isSilent(text)) return
      const all = pieces(text, mail.max(kind).maxText - SIGN),
        some = all.slice(0, PIECES),
        at = by === BY.here && r.place ? (JSON.parse(r.place) as Place) : mail.home(kind)
      if (!at) return
      some.forEach((y, i) =>
        mail.put(kind, `said:${x.id}:${s.id}:${n.seq}:${i}`, at, {
          text: i ? y : signed(x, y),
          ...(i === some.length - 1 && {
            note: [
              all.length > PIECES && say(kind, 'bot.rest', { title: x.name }),
              (helpers.state(x.id).ask?.at ?? 0) >= n.at && say(kind, 'bot.changeThere'),
            ]
              .filter(Boolean)
              .join('\n'),
          }),
        }),
      )
    }
    for (const e of o.db.events(s.id, seen)) {
      last = e.seq
      if ('parent' in e && e.parent) continue
      // words that went into a running turn leave it whose it was, but for those from here
      if (e.type === 'user') {
        if (e.bot) by = BY.here
        else if (!turn) by = human(e) && !e.automation ? BY.there : BY.self
      } else if (e.type === 'turn_start') turn = { seq: e.seq, at: e.ts, text: '', error: '' }
      else if (!turn) continue
      else if (e.type === 'assistant_text') ((turn.text = e.text), (turn.error = ''))
      else if (e.type === 'error' || e.type === 'usage_limit') turn.error = e.message
      else if (e.type === 'turn_end') {
        finish(turn)
        turn = null
        seen = e.seq
      }
    }
    if (turn && !midTurn(s.status)) {
      finish({ ...turn, error: turn.error || say(kind, 'bot.failed') }) // cut: hostd's restart or an archive ended it
      seen = last
    } else if (!turn) seen = last
    if (seen !== r.seen || (by !== r.by && !turn))
      db.query('UPDATE bot_talks SET seen = ?, by = ? WHERE kind = ? AND helper = ?').run(
        ...([seen, seen === last ? by : r.by, kind, x.id] as const),
      )
  }
  // What the talk's agent and its tasks ask, each in a message of its own: a reply to it is the answer.
  // One that waits no more is asked:… (closeAsks).
  const askKey = (s: SessionId, id: string) => `ask:${s}:${id}`
  const roomOf = (kind: BotKind, by: Place['by']) => {
    const { maxText, maxCode } = mail.max(kind)
    return { maxText: maxText - SIGN, maxCode, approve: !!may(kind)?.approve, by }
  }
  const sayOf = (kind: BotKind) => (k: MsgKey, vars?: Record<string, string | number>) => say(kind, k, vars)
  const isAsk = (e: SessionEvent): e is AskEvent => e.type === 'approval_request' || e.type === 'question'
  const askOf = (s: SessionId, id: string) => o.db.events(s, 0).find((e): e is AskEvent => isAsk(e) && e.id === id)
  const taskOf = (s: Session) => (s.talk ? undefined : s)
  function showAsks(kind: BotKind, x: Helper, s: Session) {
    const home = mail.home(kind)
    if (!home || helpers.state(x.id).quiet) return
    for (const [id] of sessions.asks(s.id)) {
      const key = askKey(s.id, id),
        ask = askOf(s.id, id)
      if (!ask) continue
      const m = askOut(ask, roomOf(kind, home.by), sayOf(kind))
      mail.put(kind, key, home, { ...m, text: signed(x, m.text ?? '', taskOf(s)) })
    }
  }
  // Those that wait no more, with how they ended.
  function closeAsks(kind: BotKind, x: Helper, s: Session) {
    const open = mail.keys(kind, `ask:${s.id}:`)
    if (!open.length) return
    const waits = new Set(sessions.asks(s.id).map(([id]) => askKey(s.id, id)))
    for (const key of open) {
      const place = mail.placeOf(kind, key)
      if (waits.has(key) || !place) continue
      const id = key.slice(askKey(s.id, '').length),
        ask = askOf(s.id, id),
        end = o.db
          .events(s.id, ask?.seq ?? 0)
          .find((e): e is AskEnd => (e.type === 'approval_resolved' || e.type === 'answered') && e.id === id)
      if (!ask) continue
      const here = mail.pressed(kind, key, 'yes') ?? mail.pressed(kind, key, 'no')
      const out = askDone(
        ...([ask, end, here !== undefined, roomOf(kind, place.by), sayOf(kind)] as const),
        clock(kind, end?.ts ?? Date.now()),
      )
      mail.put(kind, key, place, { ...out, text: signed(x, out.text ?? '', taskOf(s)) })
      mail.rekey(kind, key, `asked:${s.id}:${id}`)
    }
  }
  function look(s: Session) {
    const x = s.helper && helpers.on() ? helpers.get(s.helper) : null,
      parent = !s.talk && s.parent ? o.db.get(s.parent) : null
    if (!x || !(s.talk || parent?.talk)) return
    for (const kind of BOT_KINDS)
      if (mail.on(kind) && mail.home(kind))
        db.transaction(() => {
          if (s.talk) show(kind, x, s)
          closeAsks(kind, x, s)
          showAsks(kind, x, s)
        })()
  }

  // What the human wrote ---------------------------------------------------------------------------------------------
  const ASK = /^ask(?:ed)?:([^:]+):(.+)$/
  function whose(kind: BotKind, { to, place }: Message, among: Helper[]) {
    const key = mail.sent(kind, to ?? place.thread)?.key,
      said = /^said:([^:]+):/.exec(key ?? '')?.[1],
      id =
        among.find((x) => x.id === said)?.id // before 0.17.0: a number of 0.16 is no bot's
        ?? (ASK.test(key ?? '') ? o.db.get(ASK.exec(key!)![1] as SessionId)?.helper : undefined)
        ?? db
          .query<{ helper: string }, Bind>('SELECT helper FROM bot_places WHERE kind = ? AND place = ?')
          .get(kind, JSON.stringify(place))?.helper
    return { key, helper: among.find((x) => x.id === id), known: !!id }
  }
  // Words with no name, in no bot's place: to whom the human wrote last, else to the one that the messenger was made for.
  const lastOf = (kind: BotKind, among: Helper[]) => {
    const id =
      db
        .query<{ helper: string }, Bind>(
          'SELECT helper FROM bot_talks WHERE kind = ? AND at > 0 ORDER BY at DESC LIMIT 1',
        )
        .get(kind)?.helper ?? mail.owner(kind)?.helper
    return among.find((x) => x.id === id) ?? (among.length === 1 ? among[0] : undefined)
  }
  const optionOf = (q: NonNullable<ReturnType<typeof plainQuestion>>, text: string) =>
    q.options.find((y) => y.label.toLowerCase() === text.toLowerCase())?.label ?? (q.custom ? text : undefined)
  // Does what the message says; false: not yet, the foreman still answers.
  async function message(kind: BotKind, e0: Message): Promise<boolean> {
    let e = e0
    const one = (f: () => unknown) => db.transaction(() => (f(), mail.done(kind, e.id), true))()
    if (!e.text) return one(() => e.files && reply(kind, e, { text: say(kind, 'bot.noFiles') }))
    if (Date.now() - e.at > Duration.Day)
      return one(() => reply(kind, e, { text: say(kind, 'bot.old'), note: say(kind, 'bot.oldNote') }))
    const all = bots(),
      to = spokenTo(e.text, all),
      at = whose(kind, e, all)
    if (to) e = { ...e, text: to.text }
    // Under a card the words are about it while its question waits, unless they name a bot.
    const card = !to?.helper && !at.known ? cards.at(kind, e.place) : null
    if (card && (cards.open(card) || !to)) return cards.message(card, e, to?.foreman)
    if (to ? to.foreman : !at.known && foreman.at(kind, e.place))
      return db.transaction(() => foreman.message(kind, e))()
    if (e.files) reply(kind, e, { text: say(kind, 'bot.noFiles') })
    const [, asker, askId] = (!to && ASK.exec(at.key ?? '')) || []
    if (asker && askId && (await answer(kind, e, asker as SessionId, askId))) return true
    const x = to?.helper ?? at.helper ?? lastOf(kind, all)
    if (!x)
      return one(() =>
        reply(kind, e, {
          text: all.length
            ? say(kind, 'bot.who', { names: all.map((y) => `@${plain(y.name)}`).join(', ') })
            : say(kind, 'bot.none'),
        }),
      )
    if (helpers.spent(x.id))
      return one(() =>
        reply(kind, e, { text: say(kind, 'bot.spent', { name: x.name, usd: trimDollars(x.maxUsd ?? 0) }) }),
      )
    const s = await chats.talk(x.id)
    rowOf(kind, x.id, s)
    db.query('UPDATE bot_talks SET place = ?, at = ? WHERE kind = ? AND helper = ?').run(
      ...([JSON.stringify(e.place), Date.now(), kind, x.id] as const),
    )
    db.query('INSERT OR REPLACE INTO bot_places (kind, place, helper) VALUES (?, ?, ?)').run(
      ...([kind, JSON.stringify(e.place), x.id] as const),
    )
    const [[id] = []] = sessions.asks(s.id)
    if (id && (await answer(kind, e, s.id, id))) return true
    await sessions.send(
      { session: s.id, text: e.text, rid: `${BOT_RID}${e.id}` },
      { queue: true, calm: true, taken: () => mail.done(kind, e.id) },
    )
    mail.done(kind, e.id) // a queued one's
    return true
  }
  // The words answer that question, if it still waits and words may.
  async function answer(kind: BotKind, e: Message, session: SessionId, id: string) {
    const qs = o.db.has(session) && sessions.asks(session).find(([y]) => y === id)?.[1],
      q = qs && plainQuestion(qs, !!may(kind)?.approve),
      picked = q && optionOf(q, e.text)
    if (!picked) return false
    mail.done(kind, e.id) // first: an answer that is lost is asked again, one that comes twice answers another question
    await sessions.answer({ session, id, answers: [[picked]] })
    return true
  }
  async function press(kind: BotKind, e: Extract<Inbound, { kind: 'press' }>) {
    mail.done(kind, e.id)
    const on = mail.sent(kind, e.message)
    if (!on) return
    const [, session, id] = ASK.exec(on.key) ?? []
    if (session && id && o.db.has(session as SessionId)) return pressAsk(kind, session as SessionId, id, on.place, e)
    await cards.press(kind, on, e)
    return foreman.press(kind, on, e.button, e.at)
  }
  // The ask that the button is on, if it still waits and the button is one that it has now.
  async function pressAsk(
    kind: BotKind,
    session: SessionId,
    id: string,
    { by }: Place,
    { button }: { button: string },
  ) {
    const ask = askOf(session, id)
    if (
      !ask
      || !sessions.asks(session).some(([y]) => y === id)
      || !askOut(ask, roomOf(kind, by), sayOf(kind)).buttons?.some((b) => b.id === button)
    )
      return later(session)
    if (ask.type === 'question')
      await sessions.answer({ session, id, answers: [[ask.questions[0]!.options[Number(button.slice(1))]!.label]] })
    else await sessions.approve({ session, id, decision: button === 'yes' ? 'allow' : 'deny' })
  }

  const trouble = (kind: BotKind, e: Inbound) => (x: Error) => {
    if (!mail.on(kind)) return false // hostd stops: the next start does it
    mail.done(kind, e.id)
    reply(kind, e, { text: o.redact(x.message).slice(0, 500) })
    return true
  }
  const under = new Set<string>() // the presses under way
  const busy = new Set<string>() // the threads whose messages go in
  // A thread's messages one by one; the presses at once, or a question would wait for the turn that waits for its answer.
  function got(kind: BotKind) {
    for (const e of mail.undone(kind))
      if (e.kind === 'press' && !under.has(e.id)) {
        under.add(e.id)
        void press(kind, e)
          .catch(trouble(kind, e))
          .finally(() => under.delete(e.id))
      }
    const nextOf = (thread?: string) =>
      mail.undone(kind).filter((x): x is Message => x.kind === 'message' && (!thread || x.place.thread === thread))
    for (const { place } of nextOf()) {
      const { thread } = place,
        id = `${kind}/${place.channel}/${thread}`
      if (busy.has(id)) continue
      busy.add(id)
      void (async () => {
        for (let e; (e = nextOf(thread)[0]);) if (!(await message(kind, e).catch(trouble(kind, e)))) break
        busy.delete(id)
      })()
    }
  }

  // What nobody dealt with yet. While the bots are off it starts nothing.
  const rest = () => {
    for (const kind of BOT_KINDS) if (mail.on(kind) && mail.undone(kind).length) got(kind)
  }

  const due = new Set<SessionId>()
  const later = (id: SessionId) => {
    if (!due.size)
      queueMicrotask(() => {
        const ids = [...due]
        due.clear()
        for (const x of ids) {
          const s = o.db.get(x)
          if (s) look(s)
        }
      })
    due.add(id)
  }
  const TELLS = new Set<SessionEvent['type']>([
    'turn_end',
    'approval_request',
    'approval_resolved',
    'question',
    'answered',
    'error',
  ])
  // The talks that a messenger tells of, from now on: else the first turn of a new one would count as told.
  const meet = () => {
    if (!helpers.on()) return
    for (const kind of BOT_KINDS)
      if (mail.on(kind) && mail.home(kind))
        for (const x of helpers.all()) {
          const s = chats.talkOf(x.id)
          if (s) rowOf(kind, x.id, s)
        }
  }
  return {
    got,
    meet,
    // Words that waited for the foreman's answer go on.
    tick() {
      meet()
      cards.tick()
      rest()
    },
    onEvent: (e: SessionEvent) => void (TELLS.has(e.type) && later(e.session)),
    // The factory's journal moved.
    look() {
      foreman.look()
      cards.look()
      rest()
    },
    // Whom the human may write to by name.
    hint: (lang: string) => namesHint(bots()[0]?.name, o.line.projects().length > 0, langOf(lang)),
    // hostd started, or a messenger came back: what was not told.
    start() {
      meet()
      for (const x of bots()) {
        const s = chats.talkOf(x.id)
        if (s) for (const y of [s, ...chats.tasksOf(s.id)]) later(y.id)
      }
      this.look()
    },
    drop(kind: BotKind) {
      for (const x of ['bot_talks', 'bot_places']) db.query(`DELETE FROM ${x} WHERE kind = ?`).run(kind)
      foreman.drop(kind)
      cards.drop(kind)
    },
  }
}
export type BotTalk = ReturnType<typeof createBotTalk>

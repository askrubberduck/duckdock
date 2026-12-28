// A messenger's dialogs: each hangs on one message of the human's and is one chat. What it shows is read from the chat's
// own log and laid in the bot's mail, so what a restart or a lost connection cuts short is laid there again.
import { hostname } from 'node:os'

import type { Inbound, Outbound, Place } from '../bot-port.ts'
import { agentName, namesHint, trimDollars } from '../client/look.ts'
import { langOf, locale, type MsgKey, t } from '../i18n/index.ts'
import { asAutomationId } from '../ids.ts'
import {
  type Automation,
  type AutomationEvent,
  type AutomationId,
  type AutomationPlace,
  type AutomationRun,
  BOT_KINDS,
  type BotKind,
  type Helper,
  type HelperId,
  midTurn,
  originName,
  type ProjectId,
  RUN_ACTIVE,
  type SessionEvent,
  type SessionId,
  shelved,
} from '../protocol.ts'
import { human } from './approval-review.ts'
import { BOT_RID } from './automation-chats.ts'
import { type AskEnd, type AskEvent, askDone, askOut, plainQuestion } from './bot-asks.ts'
import { createBotCards, type LineCards } from './bot-cards.ts'
import { createBotForeman, type LineTalk } from './bot-foreman.ts'
import type { BotMail } from './bot-mail.ts'
import { spokenTo } from './bot-names.ts'
import type { Db } from './db.ts'
import { type Bind, table } from './schema.ts'
import type { Sessions } from './sessions.ts'

const DAY = 86_400_000
const LATE = 5 * 60_000 // a task that waited so long for its host: the human is told
const PIECES = 3 // the messages that a long answer takes at most

type Message = Extract<Inbound, { kind: 'message' }>
type Row = {
  id: number
  kind: BotKind
  place: string
  task: string // the id of the message that began it
  text: string // the task's words; after a start that failed, those before too
  automation: string
  at: number
  taken: number
  project: string | null // null: the bot asked which
  session: SessionId | null
  seen: number // the chat's log up to here is told
  helper: HelperId | null // whose one lasting talk it is; none: a thread from before 0.16.0, a chat of its own
  ours: number // its last turn came from here, so what the agent goes on with by itself is told here too
}
type Dialog = Omit<Row, 'place' | 'project'> & { place: Place; project: AutomationPlace | null }
const toDialog = (r: Row): Dialog => ({
  ...r,
  place: JSON.parse(r.place) as Place,
  project: r.project ? (JSON.parse(r.project) as AutomationPlace) : null,
})

// A long text in pieces of at most max characters, cut at a line's end where there is one. A code block that a cut goes
// through ends before it and begins again after it.
export function pieces(text: string, max: number): string[] {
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

const nameOf = (p: AutomationPlace, parts = 1) =>
  p.kind === 'repo' ? originName(p.origin, parts) : p.kind === 'folder' ? p.path.split('/').slice(-parts).join('/') : ''
// Its name among the others: with its owner where two are alike.
const nameIn = (p: AutomationPlace, all: readonly AutomationPlace[]) =>
  nameOf(p, all.some((x) => x !== p && nameOf(x) === nameOf(p)) ? 2 : 1)
// A pick's button is on the project, not on its number: the bot's projects may change under it.
const pickId = (p: AutomationPlace) => `p${Bun.hash(JSON.stringify(p)).toString(36)}`

// Whose its runs are in the journal.
const runsOf = (kind: BotKind) => asAutomationId(`bot-${kind}`)
// The bot that answers in a messenger to words with no name, and what the human may do there.
export type BotLine = { helper: Helper; approve: boolean; foreman: boolean }

export function createBotTalk(o: {
  db: Db
  mail: BotMail
  sessions: Sessions
  owner: (kind: BotKind) => BotLine | undefined // none: the messenger has no bot, or the bots are off
  begin: (id: AutomationId, e: AutomationEvent, place: AutomationPlace) => void // its run's row, at once
  redact: (s: string) => string
  run: (automation: string, key: string) => AutomationRun | undefined
  helpers: { all: () => Helper[]; free: (id: HelperId, project: ProjectId) => Helper | 'helper' | 'spent' | 'bots' }
  line: LineTalk
  cards: LineCards
}) {
  const { mail, sessions } = o,
    db = o.db.raw
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS bot_dialogs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      place TEXT NOT NULL,
      task TEXT NOT NULL,
      text TEXT NOT NULL,
      automation TEXT NOT NULL,
      at INTEGER NOT NULL,
      taken INTEGER NOT NULL,
      project TEXT,
      session TEXT,
      seen INTEGER NOT NULL DEFAULT 0,
      ours INTEGER NOT NULL DEFAULT 1,
      helper TEXT
    )
  `,
  )
  // Where a helper's talk has been: it goes on from each of these places, till another helper is called there.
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
  // The newest: a place may begin again, once its chat is gone or did not start.
  const find = (where: string, ...bind: Bind) => {
    const r = db.query<Row, Bind>(`SELECT * FROM bot_dialogs WHERE ${where} ORDER BY id DESC LIMIT 1`).get(...bind)
    return r && toDialog(r)
  }
  const talkOf = (kind: BotKind, helper: HelperId) => find('kind = ? AND helper = ?', kind, helper)
  const at = (kind: BotKind, p: Place) => {
    const place = JSON.stringify(p)
    return (
      find('kind = ? AND helper = (SELECT helper FROM bot_places WHERE kind = ? AND place = ?)', kind, kind, place)
      ?? find('kind = ? AND place = ?', kind, place)
    )
  }
  const been = (kind: BotKind, p: Place, helper: HelperId) =>
    db
      .query('INSERT OR REPLACE INTO bot_places (kind, place, helper) VALUES (?, ?, ?)')
      .run(kind, JSON.stringify(p), helper)
  const ofChat = (id: SessionId) => find('session = ?', id)
  const say = (kind: BotKind, k: MsgKey, vars?: Record<string, string | number>) =>
    t(k, vars, langOf(mail.langOf(kind)))
  const clock = (kind: BotKind, ms: number) =>
    new Date(ms).toLocaleTimeString(langOf(mail.langOf(kind)) === 'ru' ? 'ru' : locale(), {
      hour: '2-digit',
      minute: '2-digit',
    })
  // An answer to one message, beside the dialog.
  const reply = (kind: BotKind, e: Inbound, m: Outbound) => mail.put(kind, `re:${e.id}`, e.place, m)
  const keyOf = (d: Pick<Dialog, 'task'>) => `bot:${d.task}`
  const helperOf = (id: HelperId | null) => (id ? o.helpers.all().find((x) => x.id === id) : undefined)
  // Where a helper's talk may go.
  const placesOf = (helper: Helper): AutomationPlace[] =>
    o.db
      .projects()
      .filter((p) => !p.auto && (helper.projects?.includes(p.id) ?? true))
      .map((p) => ({ kind: 'folder', path: p.path }))
  const foreman = createBotForeman({
    db,
    mail,
    line: o.line,
    say,
    clock,
    approve: (kind) => !!o.owner(kind)?.approve,
  })

  const cards = createBotCards({
    ...{ db, mail, line: o.cards, say, clock },
    on: (kind) => !!o.owner(kind)?.foreman,
    kinds: () => BOT_KINDS.filter(mail.on),
  })

  // The dialog's messages -----------------------------------------------------------------------------------------
  type Phase = { word: string; note?: string; stop?: boolean }
  // A helper's says who it is.
  const wordOf = (d: Dialog, word: string) => {
    const name = helperOf(d.helper)?.name
    return !name
      ? word
      : word === say(d.kind, 'bot.working')
        ? say(d.kind, 'bot.works', { name })
        : `${name}: ${word[0]!.toLowerCase()}${word.slice(1)}`
  }
  function card(d: Dialog, key: string, { word, note, stop }: Phase) {
    const again =
        key === cardOf(d)
        && !!d.helper
        && !!find('kind = ? AND helper = ? AND id < ? AND session NOT NULL', d.kind, d.helper, d.id)
        && say(d.kind, 'bot.anew'),
      s = d.session && o.db.get(d.session),
      late = key === cardOf(d) && d.taken - d.at > LATE && say(d.kind, 'bot.late', { at: clock(d.kind, d.taken) })
    const by = [
      nameOf(d.project!),
      s && [agentName(s.agent), s.model].filter(Boolean).join(', '),
      hostname().split('.')[0],
    ]
    mail.put(d.kind, key, d.place, {
      text: `**${wordOf(d, word)}**`,
      note: [by.filter(Boolean).join(' · '), again, late, note].filter(Boolean).join('\n'),
      ...(stop && { buttons: [{ id: 'stop', label: say(d.kind, 'bot.stop') }] }),
    })
  }
  const cardOf = (d: Dialog, turn?: number) => `card:${d.id}${turn === undefined ? '' : `:${turn}`}`
  // The first turn goes on with the card that its run began.
  const turnCard = (d: Dialog, turn: number) =>
    cardOf(d, o.db.lastEvent(d.session!, 'turn_start', turn) ? turn : undefined)
  // Before its chat is there, as its run stands.
  function showRun(d: Dialog) {
    const r = o.run(d.automation, keyOf(d))
    if (!d.project || !r) return
    const w = (k: MsgKey) => say(d.kind, k)
    if (r.state === 'queued') return card(d, cardOf(d), { word: w('bot.queued') })
    if (r.state === 'starting' || r.state === 'running') return card(d, cardOf(d), { word: w('bot.starting') })
    const why = r.skip ? w(`auto.skip.${r.skip}`) : r.note
    card(d, cardOf(d), { word: w('bot.failed'), note: [why, w(`bot.goOn.${d.place.by}`)].filter(Boolean).join('\n') })
  }
  // A turn's end: what the agent said last, in a message of its own, since a changed one calls nobody.
  function answer(d: Dialog, turn: number, text: string, title: string) {
    const all = pieces(text, mail.max(d.kind).maxText),
      some = all.slice(0, PIECES),
      name = helperOf(d.helper)?.name,
      own = !!d.helper && o.owner(d.kind)?.helper.id === d.helper // it hears words with no name too
    some.forEach((x, i) =>
      mail.put(d.kind, `said:${d.id}:${turn}:${i}`, d.place, {
        text: x,
        ...(i === some.length - 1 && {
          note: [
            all.length > PIECES && say(d.kind, 'bot.rest', { title }),
            !own
              && d.place.by === 'reply' // nothing there looks like a thread
              && (name ? say(d.kind, 'bot.goOnBy', { name }) : say(d.kind, 'bot.goOn.reply')),
          ]
            .filter(Boolean)
            .join('\n'),
        }),
      }),
    )
  }
  // What the agent asks: open, or how it ended if it was shown at all.
  const askKey = (d: Dialog, id: string) => `ask:${d.id}:${id}`
  const roomOf = ({ kind, place }: Dialog) => ({
    ...mail.max(kind),
    approve: !!o.owner(kind)?.approve,
    by: place.by,
  })
  const sayOf = (kind: BotKind) => (k: MsgKey, vars?: Record<string, string | number>) => say(kind, k, vars)
  const showAsk = (d: Dialog, e: AskEvent) =>
    mail.put(d.kind, askKey(d, e.id), d.place, askOut(e, roomOf(d), sayOf(d.kind)))
  function closeAsk(d: Dialog, e: AskEvent, end: AskEnd | undefined, ts: number) {
    const key = askKey(d, e.id)
    if (!mail.has(d.kind, key)) return
    const here = mail.pressed(d.kind, key, 'yes') ?? mail.pressed(d.kind, key, 'no')
    mail.put(d.kind, key, d.place, askDone(e, end, here !== undefined, roomOf(d), sayOf(d.kind), clock(d.kind, ts)))
  }
  // The chat's log since what is told, turn by turn. A turn of the human's in duckdock stays there.
  type Turn = { seq: number; key: string; at: number; open: Map<string, AskEvent>; text: string; error: string }
  function show(d: Dialog) {
    const s = d.session && o.db.get(d.session)
    if (!s || !mail.on(d.kind) || (d.helper && !helperOf(d.helper))) return // a removed bot says nothing more
    const w = (k: MsgKey, vars?: Record<string, string | number>) => say(d.kind, k, vars),
      waits = new Set(sessions.asks(s.id).map(([id]) => id)),
      asked = new Map<string, AskEvent>()
    let { ours, seen } = d,
      next = ours, // of what the human wrote into a turn: it counts only if that turn was cut short
      held = false, // an ask outlives its turn (a plan of Codex): it is read again till it is answered
      last = { seq: d.seen, ts: Date.now() },
      turn: Turn | null = null
    // cut: hostd's restart or an archive ended it, with no turn_end in the log
    const finish = (x: Turn, ts: number, cut: boolean) => {
      if (!ours) return
      const min = Math.round((ts - x.at) / 60_000),
        stopped = mail.pressed(d.kind, x.key, 'stop'),
        left = !cut && [...x.open.keys()].some((id) => waits.has(id))
      held ||= left
      for (const [id, ask] of x.open) !cut && waits.has(id) ? showAsk(d, ask) : closeAsk(d, ask, undefined, ts)
      card(d, x.key, {
        word: stopped
          ? w('bot.stopped')
          : cut || x.error
            ? w('bot.failed')
            : left
              ? w('bot.waits')
              : min
                ? w('bot.doneIn', { n: min })
                : w('bot.done'),
      })
      if ((cut || x.error) && !stopped)
        mail.put(d.kind, `said:${d.id}:${x.seq}:0`, d.place, {
          ...(x.error && { text: pieces(x.error, mail.max(d.kind).maxText)[0] }),
          note: w(`bot.goOn.${d.place.by}`),
        })
      else if (x.text) answer(d, x.seq, x.text, s.title)
    }
    for (const e of o.db.events(s.id, d.seen)) {
      last = e
      if ('parent' in e && e.parent) continue
      if (human(e)) {
        next = (e.type === 'user' && e.bot) || !o.db.lastEvent(s.id, 'user', e.seq) ? 1 : 0
        if (!turn) ours = next
      } else if (e.type === 'turn_start') {
        if (turn) {
          finish(turn, e.ts, true)
          ours = next
        }
        turn = { seq: e.seq, key: turnCard(d, e.seq), at: e.ts, open: new Map(), text: '', error: '' }
      } else if (e.type === 'approval_resolved' || e.type === 'answered') {
        const ask = asked.get(e.id)
        turn?.open.delete(e.id)
        if (ask) closeAsk(d, ask, e, e.ts)
      } else if (e.type === 'approval_request' || e.type === 'question') {
        asked.set(e.id, e)
        if (turn) turn.open.set(e.id, e)
        else if (ours && waits.has(e.id)) {
          held = true // of an agent in the background: no turn is open
          showAsk(d, e)
        }
      } else if (!turn) continue
      else if (e.type === 'assistant_text') ((turn.text = e.text), (turn.error = ''))
      else if (e.type === 'error' || e.type === 'usage_limit') turn.error = e.message
      else if (e.type === 'turn_end') {
        finish(turn, e.ts, false)
        turn = null
        next = ours
        if (!held) seen = e.seq
      }
    }
    if (turn && !midTurn(s.status)) {
      finish(turn, last.ts, true)
      ours = next
      if (!held) seen = last.seq // told once: the messages of it may be swept
    } else if (turn && ours) {
      card(d, turn.key, {
        word: w(turn.open.size ? 'bot.waits' : 'bot.working'),
        stop: true,
      })
      for (const ask of turn.open.values()) showAsk(d, ask)
    }
    if (seen !== d.seen || ours !== d.ours)
      db.query('UPDATE bot_dialogs SET seen = ?, ours = ? WHERE id = ?').run(seen, ours, d.id)
  }

  // What the human wrote --------------------------------------------------------------------------------------------
  // was: the words of the task that did not start here before.
  function begin(kind: BotKind, e: Message, helper: Helper, was?: string) {
    const places = placesOf(helper),
      { name, maxUsd } = helper
    if (!places.length) return reply(kind, e, { text: say(kind, 'bot.nowhere', { name }) })
    const [first] = o.db.projects().filter((x) => places.some((y) => y.kind === 'folder' && y.path === x.path))
    if (o.helpers.free(helper.id, first!.id) === 'spent')
      return reply(kind, e, { text: say(kind, 'bot.spent', { name, usd: trimDollars(maxUsd ?? 0) }) })
    const { lastInsertRowid } = db
      .query(
        'INSERT INTO bot_dialogs (kind, place, task, text, automation, at, taken, helper) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        ...([kind, JSON.stringify(e.place), e.id, [was, e.text].filter(Boolean).join('\n\n'), runsOf(kind)] as const),
        ...([e.at, Date.now(), helper.id] as const),
      )
    const d = find('id = ?', Number(lastInsertRowid))!
    been(kind, d.place, helper.id)
    if (e.files) reply(kind, e, { text: say(kind, 'bot.noFiles') })
    if (places.length === 1) return choose(d, places)
    mail.put(kind, `pick:${d.id}`, d.place, {
      text: say(kind, 'bot.pickBy', { name }),
      note: say(kind, 'bot.pickNote'),
      buttons: places.map((p) => ({ id: pickId(p), label: nameIn(p, places) })).slice(0, 25), // the others by their names
    })
  }
  function choose(d: Dialog, places: AutomationPlace[], p = places[0]!) {
    db.query('UPDATE bot_dialogs SET project = ? WHERE id = ?').run(JSON.stringify(p), d.id)
    const by = helperOf(d.helper)?.name,
      name = nameIn(p, places)
    if (places.length > 1)
      mail.put(d.kind, `pick:${d.id}`, d.place, {
        text: say(d.kind, 'bot.projectBy', { by: by ?? '', name }),
      })
    o.begin(runsOf(d.kind), { source: 'bot', key: keyOf(d), at: d.at, text: d.text }, p)
    showRun(find('id = ?', d.id)!)
  }
  // Does what the message says; false: not yet, its chat starts.
  async function message(kind: BotKind, e0: Message): Promise<boolean> {
    let e = e0,
      d = at(kind, e.place)
    const one = (f: () => unknown) => db.transaction(() => (f(), mail.done(kind, e.id), true))()
    if (!e.text) return one(() => e.files && reply(kind, e, { text: say(kind, 'bot.noFiles') }))
    if (Date.now() - e.at > DAY)
      return one(() => reply(kind, e, { text: say(kind, 'bot.old'), note: say(kind, 'bot.oldNote') }))
    const own = o.owner(kind)
    if (!own) return one(() => reply(kind, e, { text: say(kind, 'bot.off') }))
    // before 0.16.0: a thread whose chat never began
    if (d && !d.helper && !d.session) d = null
    // A name counts anywhere but in a project's own chat, whose words may begin so.
    const to = !d || d.helper ? spokenTo(e.text, o.helpers.all()) : undefined
    if (to) e = { ...e, text: to.text }
    // Under a card the words are about it while its question waits, unless they name a helper.
    const card = (!d || d.helper) && !to?.helper ? cards.at(kind, e.place) : null
    if (card && (cards.open(card) || !(to || d))) return cards.message(card, e, to?.foreman)
    if (to ? to.foreman : !d && foreman.at(kind, e.place)) return db.transaction(() => foreman.message(kind, e))()
    // With no name, words go to whose talk is in this place, else to the messenger's own.
    const helper = to?.helper ?? (d ? helperOf(d.helper) : own.helper)
    if (helper && (to || !d)) d = talkOf(kind, helper.id)
    if (!d) return one(() => begin(kind, e, helper ?? own.helper))
    if (d.helper && !helper) return one(() => begin(kind, e, own.helper)) // that one is removed
    const moved = JSON.stringify(d.place) !== JSON.stringify(e.place)
    if (!d.project) {
      const now = d,
        { id } = d,
        places = placesOf(helper!),
        p = places.find((x) => nameIn(x, places).toLowerCase() === e.text.toLowerCase())
      if (moved && !p)
        // asked anew where they look now, with the words before
        return one(() => {
          db.query('DELETE FROM bot_dialogs WHERE id = ?').run(id)
          mail.put(kind, `pick:${id}`, now.place, { text: say(kind, 'bot.pickMoved') })
          begin(kind, e, helper!, now.text)
        })
      return one(() => {
        if (p) return choose(now, places, p)
        db.query('UPDATE bot_dialogs SET text = text || char(10, 10) || ? WHERE id = ?').run(e.text, id) // more of the task
        reply(kind, e, { text: say(kind, 'bot.pickBy', { name: helper!.name }) })
      })
    }
    if (!d.session) {
      const r = o.run(d.automation, keyOf(d)),
        was = moved ? undefined : d.text
      return r && (RUN_ACTIVE as readonly string[]).includes(r.state) ? false : one(() => begin(kind, e, helper!, was)) // it did not start: again
    }
    const s = o.db.get(d.session)
    if (!s || shelved(s))
      return one(() => (helper ? begin(kind, e, helper) : reply(kind, e, { text: say(kind, 'bot.gone') })))
    // the talk goes on where the human wrote last
    if (moved) db.query('UPDATE bot_dialogs SET place = ? WHERE id = ?').run(JSON.stringify(e.place), d.id)
    if (d.helper) been(kind, e.place, d.helper)
    if (e.files) reply(kind, e, { text: say(kind, 'bot.noFiles') })
    const [[id, qs] = [undefined, null]] = sessions.asks(s.id),
      there = id && mail.placeOf(kind, askKey(d, id)),
      apart = !!there && JSON.stringify(there) !== JSON.stringify(e.place), // words from another place are no answer to it
      q = !apart && d.ours && qs && plainQuestion(qs),
      option = q && q.options.find((x) => x.label.toLowerCase() === e.text.toLowerCase())?.label
    if (id && q && (option || q.custom)) {
      mail.done(kind, e.id) // first: an answer that is lost is asked again, one that comes twice answers another question
      await sessions.answer({ session: s.id, id, answers: [[option || e.text]] })
      return true
    }
    if (apart && helper) reply(kind, e, { text: say(kind, 'bot.waitsThere', { name: helper.name }) })
    await sessions.send(
      { session: s.id, text: e.text, rid: `${BOT_RID}${e.id}` },
      { queue: true, calm: true, taken: () => mail.done(kind, e.id) },
    )
    mail.done(kind, e.id) // a queued one's
    return true
  }
  async function press(kind: BotKind, e: Extract<Inbound, { kind: 'press' }>) {
    mail.done(kind, e.id)
    const on = mail.sent(kind, e.message),
      id = on && /^(?:card|pick|ask):(\d+)/.exec(on.key)?.[1], // the message's own dialog: another may be in its place now
      d = id ? find('kind = ? AND id = ?', kind, Number(id)) : null,
      own = o.owner(kind)
    if (!on) return
    if (!d) {
      await cards.press(kind, on, e)
      return foreman.press(kind, on, e.button, e.at)
    }
    if (!own && e.button !== 'stop') return reply(kind, e, { text: say(kind, 'bot.off') })
    if (on.key === `pick:${d.id}`) {
      const helper = helperOf(d.helper),
        places = helper ? placesOf(helper) : [],
        p = places.find((x) => pickId(x) === e.button)
      if (!d.project && p) db.transaction(() => choose(d, places, p))()
    } else if (e.button === 'stop') {
      const s = d.session && o.db.get(d.session),
        start = s && midTurn(s.status) && o.db.lastEvent(s.id, 'turn_start')
      // the turn that the button is on, never a later one
      if (start && on.key === turnCard(d, start.seq)) await sessions.interrupt({ session: s.id })
    } else if (d.session) await answerAsk(d, d.session, on.key, e.button)
  }

  // The ask that the button is on, if it still waits and the button is one that it has now.
  async function answerAsk(d: Dialog, session: SessionId, key: string, button: string) {
    const start = o.db.lastEvent(session, 'turn_start')?.seq ?? 0,
      ask = o.db
        .events(session, start)
        .find((x): x is AskEvent => (x.type === 'approval_request' || x.type === 'question') && askKey(d, x.id) === key)
    if (!ask || !sessions.asks(session).some(([id]) => id === ask.id)) return later(session)
    if (!askOut(ask, roomOf(d), sayOf(d.kind)).buttons?.some((b) => b.id === button)) return later(session)
    if (ask.type === 'question')
      await sessions.answer({
        session,
        id: ask.id,
        answers: [[ask.questions[0]!.options[Number(button.slice(1))]!.label]],
      })
    else await sessions.approve({ session, id: ask.id, decision: button === 'yes' ? 'allow' : 'deny' })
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
          const d = ofChat(x)
          if (d) show(d)
        }
      })
    due.add(id)
  }
  const TELLS = new Set<SessionEvent['type']>([
    'turn_start',
    'turn_end',
    'approval_request',
    'approval_resolved',
    'question',
    'answered',
    'error',
  ])
  return {
    got,
    // Words that waited for the foreman's answer go on.
    tick() {
      cards.tick()
      rest()
    },
    onEvent: (e: SessionEvent) => void (TELLS.has(e.type) && later(e.session)),
    // The journal moved: the dialogs whose chat is not there yet.
    look() {
      const starts = db
        .query<Row, Bind>('SELECT * FROM bot_dialogs WHERE session IS NULL AND project NOT NULL AND taken > ?')
        .all(Date.now() - DAY)
      for (const d of starts.map(toDialog)) showRun(d)
      foreman.look()
      cards.look()
      rest()
    },
    // What a run of its does: a chat in the name of the helper that the human wrote to.
    work(r: AutomationRun): Automation | undefined {
      const x = helperOf(find("automation = ? AND 'bot:' || task = ?", r.automation, r.key)?.helper ?? null)
      if (!x) return
      const { name, permission, id: helper } = x
      return {
        ...{ id: r.automation, name, on: true, sources: [], places: [r.place], hosts: { kind: 'all' as const } },
        action: { kind: 'chat', prompt: '', agent: 'claude', permission, helper }, // the helper's own agent counts
      }
    },
    // The chats that are a helper's talk in a messenger.
    talks: () =>
      Object.fromEntries(
        db
          .query<{ session: SessionId; kind: BotKind }, Bind>(
            'SELECT session, kind FROM bot_dialogs WHERE helper NOT NULL AND session NOT NULL',
          )
          .all()
          .map((x) => [x.session, x.kind]),
      ) as Record<SessionId, BotKind>,
    // Whom the human may write to by name.
    hint: (kind: BotKind, lang: string) => {
      const own = o.owner(kind)?.helper.id
      return namesHint(o.helpers.all().find((x) => x.id !== own)?.name, o.line.projects().length > 0, langOf(lang))
    },
    // A run's chat is there.
    chat({ automation, key }: AutomationRun, session: SessionId) {
      db.query("UPDATE bot_dialogs SET session = ? WHERE automation = ? AND 'bot:' || task = ?").run(
        session,
        automation,
        key,
      )
      later(session)
    },
    // hostd started: what its last one did not tell.
    start() {
      const open = db.query<{ session: SessionId }, Bind>('SELECT session FROM bot_dialogs WHERE session NOT NULL')
      for (const { session } of open.all()) later(session)
      this.look()
    },
    drop(kind: BotKind) {
      for (const x of ['bot_dialogs', 'bot_places']) db.query(`DELETE FROM ${x} WHERE kind = ?`).run(kind)
      foreman.drop(kind)
      cards.drop(kind)
    },
  }
}
export type BotTalk = ReturnType<typeof createBotTalk>

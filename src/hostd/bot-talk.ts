// A messenger's dialogs: each hangs on one message of the human's and is one chat. What it shows is read from the chat's
// own log and laid in the bot's mail, so what a restart or a lost connection cuts short is laid there again.
import { hostname } from 'node:os'

import type { Inbound, Outbound, Place } from '../bot-port.ts'
import { AGENT_NAME } from '../client/look.ts'
import { langOf, locale, type MsgKey, t } from '../i18n/index.ts'
import {
  type Automation,
  type AutomationEvent,
  type AutomationPlace,
  type AutomationRun,
  BOT_KINDS,
  type BotKind,
  midTurn,
  RUN_ACTIVE,
  type SessionEvent,
  type SessionId,
  shelved,
} from '../protocol.ts'
import { BOT_RID } from './automation-chats.ts'
import type { BotMail } from './bot-mail.ts'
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
  automation: string
  at: number
  taken: number
  project: string | null // the automation's place; null: the bot asked which
  session: SessionId | null
  seen: number // the chat's log up to here is told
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

const nameOf = (p: AutomationPlace) =>
  p.kind === 'repo'
    ? p.origin
        .replace(/\.git$/, '')
        .split(/[/:]/)
        .pop()!
    : ''

export function createBotTalk(o: {
  db: Db
  mail: BotMail
  sessions: Sessions
  automation: (kind: BotKind) => Automation | undefined // the one that hears this bot, turned on
  begin: (a: Automation, e: AutomationEvent, place: AutomationPlace) => void // its run's row, at once
  redact: (s: string) => string
  run: (automation: string, key: string) => AutomationRun | undefined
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
      automation TEXT NOT NULL,
      at INTEGER NOT NULL,
      taken INTEGER NOT NULL,
      project TEXT,
      session TEXT,
      seen INTEGER NOT NULL DEFAULT 0,
      ours INTEGER NOT NULL DEFAULT 1
    )
  `,
  )
  // The newest: a place may begin again, once its chat is gone or did not start.
  const find = (where: string, ...bind: Bind) => {
    const r = db.query<Row, Bind>(`SELECT * FROM bot_dialogs WHERE ${where} ORDER BY id DESC LIMIT 1`).get(...bind)
    return r && toDialog(r)
  }
  const at = (kind: BotKind, p: Place) => find('kind = ? AND place = ?', kind, JSON.stringify(p))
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

  // The dialog's messages -----------------------------------------------------------------------------------------
  type Phase = { word: string; note?: string; stop?: boolean }
  function card(d: Dialog, key: string, { word, note, stop }: Phase) {
    const s = d.session && o.db.get(d.session),
      late = key === cardOf(d) && d.taken - d.at > LATE && say(d.kind, 'bot.late', { at: clock(d.kind, d.taken) })
    const by = [
      nameOf(d.project!),
      s && [AGENT_NAME[s.agent], s.model].filter(Boolean).join(', '),
      hostname().split('.')[0],
    ]
    mail.put(d.kind, key, d.place, {
      text: `**${word}**`,
      note: [by.filter(Boolean).join(' · '), late, note].filter(Boolean).join('\n'),
      ...(stop && { buttons: [{ id: 'stop', label: say(d.kind, 'bot.stop') }] }),
    })
  }
  const cardOf = (d: Dialog, turn?: number) => `card:${d.id}${turn === undefined ? '' : `:${turn}`}`
  // Before its chat is there, as its run stands.
  function showRun(d: Dialog) {
    const r = o.run(d.automation, keyOf(d))
    if (!d.project || !r) return
    const w = (k: MsgKey) => say(d.kind, k)
    if (r.state === 'queued') return card(d, cardOf(d), { word: w('bot.queued') })
    if (r.state === 'starting' || r.state === 'running') return card(d, cardOf(d), { word: w('bot.starting') })
    const why = r.skip ? w(`auto.skip.${r.skip}`) : r.note
    card(d, cardOf(d), { word: w('bot.failed'), note: [why, w('bot.goOn')].filter(Boolean).join('\n') })
  }
  // A turn's end: what the agent said last, in a message of its own, since a changed one calls nobody.
  function answer(d: Dialog, end: number, text: string, title: string) {
    const all = pieces(text, mail.max(d.kind).maxText),
      some = all.slice(0, PIECES)
    some.forEach((x, i) =>
      mail.put(d.kind, `said:${d.id}:${end}:${i}`, d.place, {
        text: x,
        ...(i === PIECES - 1 && all.length > PIECES && { note: say(d.kind, 'bot.rest', { title }) }),
      }),
    )
  }
  // The chat's log since what is told, turn by turn. A turn of the human's in duckdock stays there.
  function show(d: Dialog) {
    const s = d.session && o.db.get(d.session)
    if (!s || !mail.on(d.kind)) return
    const w = (k: MsgKey, vars?: Record<string, string | number>) => say(d.kind, k, vars)
    let { ours, seen } = d,
      turn: { key: string; at: number; open: Set<string>; text: string; error: string } | null = null
    for (const e of o.db.events(s.id, d.seen)) {
      if ('parent' in e && e.parent) continue
      if (e.type === 'user' && !turn) ours = e.bot || !o.db.lastEvent(s.id, 'user', e.seq) ? 1 : 0
      else if (e.type === 'turn_start') {
        const first = !o.db.lastEvent(s.id, 'turn_start', e.seq)
        turn = { key: cardOf(d, first ? undefined : e.seq), at: e.ts, open: new Set(), text: '', error: '' }
      } else if (!turn) continue
      else if (e.type === 'approval_request' || e.type === 'question') turn.open.add(e.id)
      else if (e.type === 'approval_resolved' || e.type === 'answered') turn.open.delete(e.id)
      else if (e.type === 'assistant_text') ((turn.text = e.text), (turn.error = ''))
      else if (e.type === 'error' || e.type === 'usage_limit') turn.error = e.message
      else if (e.type === 'turn_end') {
        if (ours) {
          const min = Math.round((e.ts - turn.at) / 60_000),
            stopped = mail.pressed(d.kind, turn.key, 'stop')
          card(d, turn.key, {
            word: stopped
              ? w('bot.stopped')
              : turn.error
                ? w('bot.failed')
                : min
                  ? w('bot.doneIn', { n: min })
                  : w('bot.done'),
          })
          if (turn.error && !stopped)
            mail.put(d.kind, `said:${d.id}:${e.seq}:0`, d.place, { text: turn.error, note: w('bot.goOn') })
          else if (turn.text) answer(d, e.seq, turn.text, s.title)
        }
        turn = null
        seen = e.seq
      }
    }
    if (turn && ours)
      card(d, turn.key, {
        ...(turn.open.size ? { word: w('bot.waits'), note: w('bot.askThere') } : { word: w('bot.working') }),
        stop: true,
      })
    if (seen !== d.seen || ours !== d.ours)
      db.query('UPDATE bot_dialogs SET seen = ?, ours = ? WHERE id = ?').run(seen, ours, d.id)
  }

  // What the human wrote --------------------------------------------------------------------------------------------
  function begin(kind: BotKind, e: Message) {
    const a = o.automation(kind)
    if (!a) return reply(kind, e, { text: say(kind, 'bot.off') })
    db.query('INSERT INTO bot_dialogs (kind, place, task, automation, at, taken) VALUES (?, ?, ?, ?, ?, ?)').run(
      kind,
      JSON.stringify(e.place),
      e.id,
      a.id,
      e.at,
      Date.now(),
    )
    const d = at(kind, e.place)!
    if (e.files) reply(kind, e, { text: say(kind, 'bot.noFiles') })
    if (a.places.length === 1) return choose(d, a, a.places[0]!)
    mail.put(kind, `pick:${d.id}`, d.place, {
      text: say(kind, 'bot.pick'),
      buttons: a.places.map((p, i) => ({ id: `p${i}`, label: nameOf(p) })).slice(0, 25), // the others by their names
    })
  }
  function choose(d: Dialog, a: Automation, p: AutomationPlace) {
    db.query('UPDATE bot_dialogs SET project = ? WHERE id = ?').run(JSON.stringify(p), d.id)
    if (a.places.length > 1)
      mail.put(d.kind, `pick:${d.id}`, d.place, { text: say(d.kind, 'bot.project', { name: nameOf(p) }) })
    o.begin(a, { source: 'bot', key: keyOf(d), at: d.at, text: mail.textOf(d.kind, d.task) }, p)
    showRun(at(d.kind, d.place)!)
  }
  // Does what the message says; false: not yet, its chat starts.
  async function message(kind: BotKind, e: Message): Promise<boolean> {
    const d = at(kind, e.place),
      one = (f: () => unknown) => db.transaction(() => (f(), mail.done(kind, e.id), true))()
    if (!e.text) return one(() => e.files && reply(kind, e, { text: say(kind, 'bot.noFiles') }))
    if (Date.now() - e.at > DAY)
      return one(() => reply(kind, e, { text: say(kind, 'bot.old'), note: say(kind, 'bot.oldNote') }))
    if (!d) return one(() => begin(kind, e))
    const a = o.automation(kind)
    if (a?.id !== d.automation) return one(() => reply(kind, e, { text: say(kind, 'bot.off') }))
    if (!d.project) {
      const p = a.places.find((x) => nameOf(x).toLowerCase() === e.text.toLowerCase())
      return one(() => (p ? choose(d, a, p) : reply(kind, e, { text: say(kind, 'bot.pick') })))
    }
    if (!d.session) {
      const r = o.run(d.automation, keyOf(d))
      return r && (RUN_ACTIVE as readonly string[]).includes(r.state) ? false : one(() => begin(kind, e)) // it did not start: again
    }
    const s = o.db.get(d.session)
    if (!s || shelved(s)) return one(() => reply(kind, e, { text: say(kind, 'bot.gone') }))
    if (e.files) reply(kind, e, { text: say(kind, 'bot.noFiles') })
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
      d = on && at(kind, on.place),
      a = o.automation(kind)
    if (!d || a?.id !== d.automation) return
    if (on.key === `pick:${d.id}`) {
      const p = a.places[Number(e.button.slice(1))]
      if (!d.project && p) db.transaction(() => choose(d, a, p))()
    } else if (e.button === 'stop') {
      const s = d.session && o.db.get(d.session),
        start = s && midTurn(s.status) && o.db.lastEvent(s.id, 'turn_start')
      // the turn that the button is on, never a later one
      if (start && start.seq > d.seen && [cardOf(d), cardOf(d, start.seq)].includes(on.key))
        await sessions.interrupt({ session: s.id })
    }
  }

  const trouble = (kind: BotKind, e: Inbound) => (x: Error) => {
    mail.done(kind, e.id)
    reply(kind, e, { text: o.redact(x.message).slice(0, 500) })
    return true
  }
  const under = new Set<string>() // the presses under way
  const busy = new Set<BotKind>()
  // The messages one by one; the presses at once, or a question would wait for the turn that waits for its answer.
  async function got(kind: BotKind) {
    for (const e of mail.undone(kind))
      if (e.kind === 'press' && !under.has(e.id)) {
        under.add(e.id)
        void press(kind, e)
          .catch(trouble(kind, e))
          .finally(() => under.delete(e.id))
      }
    if (busy.has(kind)) return
    busy.add(kind)
    const wait = new Set<string>() // the dialogs whose chat starts: their next messages keep their order
    try {
      for (;;) {
        const e = mail.undone(kind).find((x): x is Message => x.kind === 'message' && !wait.has(x.place.thread))
        if (!e) break
        if (!(await message(kind, e).catch(trouble(kind, e)))) wait.add(e.place.thread)
      }
    } finally {
      busy.delete(kind)
    }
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
  ])
  return {
    got: (kind: BotKind) => void got(kind),
    onEvent: (e: SessionEvent) => void (TELLS.has(e.type) && later(e.session)),
    // The journal moved: the dialogs whose chat is not there yet.
    look() {
      const starts = db
        .query<Row, Bind>('SELECT * FROM bot_dialogs WHERE session IS NULL AND project NOT NULL AND taken > ?')
        .all(Date.now() - DAY)
      for (const d of starts.map(toDialog)) showRun(d)
      for (const kind of BOT_KINDS) if (mail.undone(kind).length) void got(kind)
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
      const open = db.query<{ session: SessionId }, Bind>(
        'SELECT session FROM bot_dialogs WHERE session NOT NULL AND taken > ?',
      )
      for (const { session } of open.all(Date.now() - 7 * DAY)) later(session)
      this.look()
    },
    unsent: (r: AutomationRun) => {
      const d = r.source === 'bot' && find("automation = ? AND 'bot:' || task = ?", r.automation, r.key)
      return !!d && mail.unsent(d.kind, d.place)
    },
    drop: (kind: BotKind) => db.query('DELETE FROM bot_dialogs WHERE kind = ?').run(kind),
  }
}
export type BotTalk = ReturnType<typeof createBotTalk>

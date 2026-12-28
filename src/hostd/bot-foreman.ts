// The human's talk with the foreman in a messenger: a question about a project's line, its answer, and the steps that it
// offers, each a message with buttons. The talk itself is the factory's (factory-talk-line.ts): here is where it is shown.
import type { Database } from 'bun:sqlite'

import type { Inbound, Outbound, Place } from '../bot-port.ts'
import { trimDollars } from '../client/look.ts'
import { langOf, type MsgKey } from '../i18n/index.ts'
import { type BotKind, type FactoryLineTalk, isKind, type Params, type ProjectId, type Result } from '../protocol.ts'
import { visible } from './bot-asks.ts'
import type { BotMail } from './bot-mail.ts'
import { type Bind, table } from './schema.ts'

export type LineTalk = {
  projects: () => { id: ProjectId; name: string }[] // those with a factory line
  chat: (p: Params<'factory.chat'>) => Result<'factory.chat'>
  // calm: the human's words move nothing, even an order: it is offered as a step
  ask: (p: Params<'factory.chat_ask'>, o: { calm: boolean }) => Result<'factory.chat_ask'>
  act: (p: Params<'factory.chat_do'>) => unknown
}
type Message = Extract<Inbound, { kind: 'message' }>
type Row = {
  id: number
  kind: BotKind
  place: string
  text: string
  project: ProjectId | null // null: the bot asked which
  talk: number | null // the question's id there
  shown: number // its answer is in the mail
}
// Someone else's words in a line of Markdown: nothing in them is any, no line and no character of its own code either.
export const plain = (s: string) =>
  visible(s)
    .replace(/[*_~`|<>[\]\\]|&(?=#?\w+;)/g, '')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/^\s*#+\s/, '')
export type Say = (kind: BotKind, k: MsgKey, vars?: Record<string, string | number>) => string

export function createBotForeman(o: {
  db: Database
  mail: BotMail
  line: LineTalk
  say: Say
  clock: (kind: BotKind, ms: number) => string
  approve: (kind: BotKind) => boolean // the human answers asks from the messenger too
}) {
  const { db, mail, line, say } = o
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS bot_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      place TEXT NOT NULL,
      text TEXT NOT NULL,
      project TEXT,
      talk INTEGER,
      shown INTEGER NOT NULL DEFAULT 0
    )
  `,
  )
  const find = (where: string, ...bind: Bind) =>
    db.query<Row, Bind>(`SELECT * FROM bot_lines WHERE ${where} ORDER BY id DESC LIMIT 1`).get(...bind)
  const at = (kind: BotKind, p: Place) => find('kind = ? AND place = ?', kind, JSON.stringify(p))
  const placeOf = (r: Row) => JSON.parse(r.place) as Place
  const nameOf = (id: ProjectId) => line.projects().find((p) => p.id === id)?.name
  const by = (r: Row) => [say(r.kind, 'foreman.name'), r.project && nameOf(r.project)].filter(Boolean).join(' · ')
  const tell = (r: Row, key: string, m: Outbound) => mail.put(r.kind, `line:${r.id}:${key}`, placeOf(r), m)
  const pick = (r: Row) =>
    tell(r, 'pick', {
      text: `**${say(r.kind, 'bot.lineOf')}**`,
      buttons: line
        .projects()
        .map((p) => ({ id: `p:${p.id}`, label: p.name }))
        .slice(0, 25),
    })

  // Puts the question; false: the foreman still answers another one.
  function ask(r: Row, project: ProjectId): boolean {
    const no = (text: string) => {
      db.query('UPDATE bot_lines SET project = ?, shown = 1 WHERE id = ?').run(project, r.id)
      tell({ ...r, project }, 'say', { text })
      return true
    }
    const { off, spent, maxUsd } = line.chat({ project })
    if (off) return no(say(r.kind, 'factory.chat.off'))
    if (spent) return no(say(r.kind, 'factory.chat.spent', { usd: trimDollars(maxUsd) }))
    try {
      const { id } = line.ask({ project, text: r.text }, { calm: !o.approve(r.kind) })
      db.query('UPDATE bot_lines SET project = ?, talk = ? WHERE id = ?').run(project, id, r.id)
      return true
    } catch (e) {
      if (isKind(e, 'busy')) return false
      throw e
    }
  }

  const step = (r: Row, key: string, { text, code, note, buttons }: Outbound) => {
    const may = o.approve(r.kind)
    tell(r, key, {
      ...{ text, code },
      note: [by(r), note, !may && say(r.kind, 'bot.askThere')].filter(Boolean).join('\n'),
      ...(may && { buttons }),
    })
  }
  function show(r: Row, x: FactoryLineTalk | undefined) {
    if (x?.state === 'asked') return
    const s = (k: MsgKey, vars?: Record<string, string | number>) => say(r.kind, k, vars),
      { did, order, acts = [] } = x ?? {}
    tell(r, 'say', {
      text:
        x?.state === 'ready'
          ? [x.say, did && s(did.done ? 'factory.chat.did' : 'factory.chat.missed', { title: plain(did.title) })]
              .filter(Boolean)
              .join('\n\n')
          : s('bot.noAnswer'),
      note: by(r),
    })
    for (const a of acts)
      if (a.do === 'first')
        step(r, `first:${a.key}`, {
          text: `**${s('bot.first', { title: plain(a.title) })}**`,
          buttons: [
            { id: 'yes', label: s('bot.firstYes'), look: 'yes' },
            { id: 'no', label: s('bot.firstNo'), look: 'no' },
          ],
        })
    if (order?.state === 'open')
      step(r, 'order', {
        text: `**${s('factory.chat.keep.q')}**`,
        code: visible(order.text),
        note: order.until
          ? s('factory.chat.keep.yesUntil', {
              date: new Date(order.until).toLocaleDateString(langOf(mail.langOf(r.kind))),
            })
          : s('factory.chat.keep.yesDoes'),
        buttons: [
          { id: 'yes', label: s('factory.chat.keep.yes'), look: 'yes' },
          { id: 'no', label: s('factory.chat.keep.no'), look: 'no' },
        ],
      })
    db.query('UPDATE bot_lines SET shown = 1 WHERE id = ?').run(r.id)
  }

  return {
    at,
    // In the caller's transaction. false: not yet, the foreman still answers.
    message(kind: BotKind, e: Message): boolean {
      const all = line.projects(),
        was = at(kind, e.place),
        done = () => (mail.done(kind, e.id), true)
      if (!all.length) {
        mail.put(kind, `re:${e.id}`, e.place, { text: say(kind, 'bot.lineOff') })
        return done()
      }
      if (was && !was.project) {
        const p = all.find((x) => x.name.toLowerCase() === e.text.toLowerCase())
        if (p) {
          if (!ask(was, p.id)) return false
          tell(was, 'pick', { text: say(kind, 'bot.project', { name: p.name }) })
          return done()
        }
        db.query('UPDATE bot_lines SET text = text || char(10, 10) || ? WHERE id = ?').run(e.text, was.id) // more of the question
        mail.put(kind, `re:${e.id}`, e.place, { text: say(kind, 'bot.lineOf') })
        return done()
      }
      const project = all.length === 1 ? all[0]!.id : was?.project,
        fresh = (): Row => {
          const { lastInsertRowid } = db
            .query('INSERT INTO bot_lines (kind, place, text) VALUES (?, ?, ?)')
            .run(kind, JSON.stringify(e.place), e.text)
          return find('id = ?', Number(lastInsertRowid))!
        }
      if (!project || !all.some((p) => p.id === project)) {
        pick(fresh())
        return done()
      }
      const r = fresh()
      if (ask(r, project)) return done()
      db.query('DELETE FROM bot_lines WHERE id = ?').run(r.id)
      return false
    },
    async press(kind: BotKind, on: { key: string; place: Place }, button: string, ts: number) {
      const [, id, ...rest] = on.key.split(':'),
        what = rest.join(':'),
        r = on.key.startsWith('line:') ? find('kind = ? AND id = ?', kind, Number(id)) : null
      if (!r) return
      if (what === 'pick') {
        const p = line.projects().find((x) => `p:${x.id}` === button)
        if (!p || r.project) return
        if (!ask(r, p.id)) return tell(r, 'busy', { text: say(kind, 'bot.lineBusy') })
        return tell(r, 'pick', { text: say(kind, 'bot.project', { name: p.name }) })
      }
      const m = mail.body(kind, on.key),
        b = m?.buttons?.find((x) => x.id === button)
      if (!m || !b || !r.project || r.talk === null) return
      const { buttons: _, ...left } = m,
        end = (note: string) => tell(r, what, { ...left, note: [m.note, note].filter(Boolean).join('\n') })
      if (!o.approve(kind)) return end(say(kind, 'bot.askThere'))
      const at = o.clock(kind, ts),
        yes = button === 'yes',
        first = what.startsWith('first:')
      try {
        if (yes || !first)
          line.act({
            ...{ project: r.project, id: r.talk },
            ...(first ? { do: 'first', key: what.slice('first:'.length) } : { do: yes ? 'keep' : 'leave' }),
          })
      } catch (e) {
        if (!isKind(e, 'stale')) throw e
        return end(say(kind, 'bot.stale', { at }))
      }
      end(say(kind, 'bot.you', { answer: b.label, at }))
    },
    // The answers that came since.
    look() {
      for (const r of db.query<Row, Bind>('SELECT * FROM bot_lines WHERE talk NOT NULL AND NOT shown').all()) {
        if (!mail.on(r.kind)) continue
        const there = !!r.project && line.projects().some((p) => p.id === r.project)
        show(r, there ? line.chat({ project: r.project! }).lines.find((x) => x.id === r.talk) : undefined)
      }
    },
    drop: (kind: BotKind) => db.query('DELETE FROM bot_lines WHERE kind = ?').run(kind),
  }
}

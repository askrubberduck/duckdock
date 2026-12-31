// The human's talk with the foreman in a messenger: a question about the line, its answer, and the steps that it
// offers, each a message with buttons. The talk itself is the factory's (factory/talk-line.ts): here is where it is shown.
import type { Database } from 'bun:sqlite'

import { didKey, trimDollars } from '../../client/look.ts'
import { langOf, type MsgKey } from '../../i18n/index.ts'
import type { Inbound, Outbound, Place } from '../../messengers/port.ts'
import {
  type BotKind,
  type FactoryLineTalk,
  isKind,
  type Params,
  type ProjectId,
  type Result,
  TALK_DOES,
} from '../../protocol.ts'
import { asProjectId } from '../../protocol/ids.ts'
import { type Bind, table } from '../schema.ts'
import { visible } from './asks.ts'
import type { BotMail } from './mail.ts'

export type LineTalk = {
  projects: () => { id: ProjectId; name: string }[] // those with a factory line
  chat: () => Result<'factory.chat'>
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
  talk: number | null // the question's id there; null: refused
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
  // before 0.17.0: of the talks by project, with ids of their own. Their messages have the key `line:<id>:…`, so a press
  // there finds no question.
  db.run('DROP TABLE IF EXISTS bot_lines')
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS bot_foreman (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      place TEXT NOT NULL,
      text TEXT NOT NULL,
      talk INTEGER,
      shown INTEGER NOT NULL DEFAULT 0
    )
  `,
  )
  const find = (where: string, ...bind: Bind) =>
    db.query<Row, Bind>(`SELECT * FROM bot_foreman WHERE ${where} ORDER BY id DESC LIMIT 1`).get(...bind)
  const at = (kind: BotKind, p: Place) => find('kind = ? AND place = ?', kind, JSON.stringify(p))
  const placeOf = (r: Row) => JSON.parse(r.place) as Place
  const nameOf = (id: ProjectId) => line.projects().find((p) => p.id === id)?.name
  const by = (r: Row, project?: ProjectId) =>
    [say(r.kind, 'foreman.name'), project && nameOf(project)].filter(Boolean).join(' · ')
  const tell = (r: Row, key: string, m: Outbound) => mail.put(r.kind, `foreman:${r.id}:${key}`, placeOf(r), m)

  // Puts the question; false: the foreman still answers another one.
  function ask(r: Row): boolean {
    const no = (text: string) => {
      db.query('UPDATE bot_foreman SET shown = 1 WHERE id = ?').run(r.id)
      tell(r, 'say', { text })
      return true
    }
    const { off, spent, maxUsd } = line.chat()
    if (off) return no(say(r.kind, 'factory.chat.off'))
    if (spent) return no(say(r.kind, 'factory.chat.spent', { usd: trimDollars(maxUsd) }))
    try {
      const { id } = line.ask({ text: r.text }, { calm: !o.approve(r.kind) })
      db.query('UPDATE bot_foreman SET talk = ? WHERE id = ?').run(id, r.id)
      return true
    } catch (e) {
      if (isKind(e, 'busy')) return false
      throw e
    }
  }

  const step = (r: Row, project: ProjectId | undefined, key: string, { text, code, note, buttons }: Outbound) => {
    const may = o.approve(r.kind)
    tell(r, key, {
      ...{ text, code },
      note: [by(r, project), note, !may && say(r.kind, 'bot.askThere')].filter(Boolean).join('\n'),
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
          ? [x.say, did && s(didKey(did), { title: plain(did.title) })].filter(Boolean).join('\n\n')
          : s('bot.noAnswer'),
      note: by(r),
    })
    for (const a of acts)
      if (a.do !== 'open')
        step(r, a.project, `${a.do}:${a.project}:${a.key}`, {
          text: `**${a.do === 'first' ? s('bot.first', { title: plain(a.title) }) : `${s(`factory.chat.${a.do}`, { title: plain(a.title) })}?`}**`,
          buttons: [
            { id: 'yes', label: s(a.do === 'first' ? 'bot.firstYes' : 'bot.stepYes'), look: 'yes' },
            { id: 'no', label: s('bot.firstNo'), look: 'no' },
          ],
        })
    if (order?.state === 'open')
      step(r, order.project, 'order', {
        text: `**${s('factory.chat.keep.q')}**`,
        code: visible(order.text),
        note: [
          !order.project && line.projects().length > 1 && s('factory.chat.keep.all'),
          order.until
            ? s('factory.chat.keep.yesUntil', {
                date: new Date(order.until).toLocaleDateString(langOf(mail.langOf(r.kind))),
              })
            : s('factory.chat.keep.yesDoes'),
        ]
          .filter(Boolean)
          .join(' '),
        buttons: [
          { id: 'yes', label: s('factory.chat.keep.yes'), look: 'yes' },
          { id: 'no', label: s('factory.chat.keep.no'), look: 'no' },
        ],
      })
    db.query('UPDATE bot_foreman SET shown = 1 WHERE id = ?').run(r.id)
  }

  return {
    at,
    // In the caller's transaction. false: not yet, the foreman still answers.
    message(kind: BotKind, e: Message): boolean {
      const done = () => (mail.done(kind, e.id), true)
      if (!line.projects().length) {
        mail.put(kind, `re:${e.id}`, e.place, { text: say(kind, 'bot.lineOff') })
        return done()
      }
      const { lastInsertRowid } = db
          .query('INSERT INTO bot_foreman (kind, place, text) VALUES (?, ?, ?)')
          .run(kind, JSON.stringify(e.place), e.text),
        r = find('id = ?', Number(lastInsertRowid))!
      if (ask(r)) return done()
      db.query('DELETE FROM bot_foreman WHERE id = ?').run(r.id)
      return false
    },
    async press(kind: BotKind, on: { key: string; place: Place }, button: string, ts: number) {
      const [, id, ...rest] = on.key.split(':'),
        what = rest.join(':'),
        r = on.key.startsWith('foreman:') ? find('kind = ? AND id = ?', kind, Number(id)) : null
      if (!r) return
      const m = mail.body(kind, on.key),
        b = m?.buttons?.find((x) => x.id === button),
        [, does, project, key] = /^(first|requeue|stop|defer):([^:]+):(.+)$/.exec(what) ?? []
      if (!m || !b || r.talk === null || (!key && what !== 'order')) return
      const { buttons: _, ...left } = m,
        end = (note: string) => tell(r, what, { ...left, note: [m.note, note].filter(Boolean).join('\n') })
      if (!o.approve(kind)) return end(say(kind, 'bot.askThere'))
      const at = o.clock(kind, ts),
        yes = button === 'yes'
      try {
        if (yes || !key)
          await line.act({
            id: r.talk,
            ...(key
              ? { do: TALK_DOES.find((d) => d === does)!, project: asProjectId(project!), key }
              : { do: yes ? 'keep' : 'leave' }),
          })
      } catch (e) {
        if (!isKind(e, 'stale')) throw e
        return end(say(kind, 'bot.stale', { at }))
      }
      end(say(kind, 'bot.you', { answer: b.label, at }))
    },
    // The answers that came since.
    look() {
      for (const r of db.query<Row, Bind>('SELECT * FROM bot_foreman WHERE talk NOT NULL AND NOT shown').all()) {
        if (!mail.on(r.kind)) continue
        show(
          r,
          line.chat().lines.find((x) => x.id === r.talk),
        )
      }
    },
    drop: (kind: BotKind) => db.query('DELETE FROM bot_foreman WHERE kind = ?').run(kind),
  }
}

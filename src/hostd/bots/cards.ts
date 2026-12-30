// The foreman's questions in a messenger: a card when a task waits for the human with the foreman's advice, its answers
// as buttons, and how it ended. Only what a later act undoes, or what goes on to a review, has a button there.
import type { Database } from 'bun:sqlite'

import { type Foreman, foremanOf, type Plain, type PlainAnswer, starts } from '../../client/factory/foreman.ts'
import { actParams, askParams, titleOf, whyLine } from '../../client/factory/words.ts'
import { inLang, langOf, type MsgKey, t } from '../../i18n/index.ts'
import { Duration } from '../../lib/time.ts'
import type { Inbound, Outbound, Place } from '../../messengers/port.ts'
import {
  type BotKind,
  type FactoryItem,
  isKind,
  isReviewFail,
  needOf,
  type Params,
  type ProjectId,
} from '../../protocol.ts'
import { type Bind, table } from '../schema.ts'
import { visible } from './asks.ts'
import { plain, type Say } from './foreman.ts'
import type { BotMail } from './mail.ts'

export type LineCards = {
  projects: () => { id: ProjectId; name: string }[]
  rev: () => number // grows with each write of the factory
  items: (project: ProjectId) => FactoryItem[]
  act: (p: Params<'factory.act'>) => unknown
  tell: (p: Params<'factory.foreman_ask'>) => unknown
}
type Message = Extract<Inbound, { kind: 'message' }>
type Row = {
  id: number
  kind: BotKind
  project: ProjectId
  key: string
  wait: string
  advice: number
  root: number // the first card of its thread
  done: number // 2: its answer is on the way
}
// These stay in duckdock: to take the work over the review, its stop or a step, and to take the task off the line.
const THERE: readonly string[] = ['toPr', 'skip', 'drop']
const LOOK_MS = Duration.Minute // a look with nothing written: what moves by the clock alone
const answerId = (a: PlainAnswer) => `a${Bun.hash(JSON.stringify(a.send)).toString(36)}`

export function createBotCards(o: {
  db: Database
  mail: BotMail
  line: LineCards
  say: Say
  clock: (kind: BotKind, ms: number) => string
  on: (kind: BotKind) => boolean // the human wants them there, and answers asks from there
  kinds: () => BotKind[]
}) {
  const { db, mail, say } = o
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS bot_cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      project TEXT NOT NULL,
      key TEXT NOT NULL,
      wait TEXT NOT NULL,
      advice INTEGER NOT NULL,
      root INTEGER NOT NULL DEFAULT 0,
      done INTEGER NOT NULL DEFAULT 0,
      UNIQUE (kind, project, key, wait, advice)
    )
  `,
  )
  // Since when a bot has them: what waited before stays in duckdock.
  table(db, 'CREATE TABLE IF NOT EXISTS bot_cards_on (kind TEXT PRIMARY KEY, since INTEGER NOT NULL)')
  db.query('UPDATE bot_cards SET done = 0 WHERE done = 2').run() // hostd stopped there: the next look says how it stands
  const find = (where: string, ...bind: Bind) =>
    db.query<Row, Bind>(`SELECT * FROM bot_cards WHERE ${where} ORDER BY id DESC LIMIT 1`).get(...bind)
  const keyOf = (r: Pick<Row, 'id'>) => `ask-card:${r.id}`
  const PART = /^ask-card:(\d+)/
  const placeOf = (r: Row): Place => mail.placeOf(r.kind, keyOf({ id: r.root || r.id })) ?? mail.home(r.kind)!
  const done = (r: Row, x = 1) => db.query('UPDATE bot_cards SET done = ? WHERE id = ?').run(x, r.id)
  // The task as the card asks about it; none: that is closed or has changed.
  const itemOf = (r: Row) => o.line.items(r.project).find((i) => i.key === r.key)
  const stands = (r: Row, i: FactoryItem | undefined) => {
    const n = i && needOf(i)
    return !!n && n.id === r.wait && 'advice' in n && n.advice?.id === r.advice && n.advice.state === 'ready'
  }

  // The card's parts that count: what each button does and every word that it sends, or no button.
  function shown(kind: BotKind, i: FactoryItem, f: Foreman, p: Plain, place: Place): Outbound {
    const s = (k: MsgKey, vars?: Record<string, string | number>) => say(kind, k, vars),
      { maxText, maxCode } = mail.max(kind),
      here = p.answers.filter((a) => !THERE.includes(a.send.do)),
      there = p.answers.filter((a) => THERE.includes(a.send.do)),
      ticket = i.prompt && here.some((a) => starts(a.send)) ? visible(i.prompt) : '',
      words = here.flatMap((a) =>
        a.words ? [`${plain(a.label)}:\n${a.was ? `${visible(a.was)}\n=> ` : ''}${visible(a.words)}`] : [],
      ),
      code = [...words, ...(ticket ? [`${s('foreman.from.ticket')}:\n${ticket}`] : [])].join('\n\n'),
      said = f.talk.findLast((x) => x.who === t('foreman.name'))?.text
    const text = [
        `**${plain(p.question)}**`,
        said && plain(said),
        f.guard && `**${plain(f.guard)}**`,
        f.reason && plain(f.reason),
        f.missing && plain(f.missing),
        ...here.map((a) =>
          a.best
            ? `**${s('bot.advises', { act: plain(a.label) })}** ${plain(a.does)}`
            : `**${plain(a.label)}.** ${plain(a.does)}`,
        ),
      ]
        .filter(Boolean)
        .join('\n\n'),
      whole = code.length <= maxCode && text.length + code.length + 100 < maxText // one message in some
    const by = [s('foreman.name'), nameOf(i.project), plain(titleOf(i))].filter(Boolean).join(' · ')
    return {
      text: whole ? text : `**${plain(p.question)}**`,
      ...(whole && code && { code }),
      note: [
        by,
        f.keeps && s('foreman.keeps'),
        ...there.map((a) => s('bot.onlyThere', { act: plain(a.label) })),
        whole ? f.asks && s(`bot.orWrite.${place.by}`) : s('bot.readThere'),
      ]
        .filter(Boolean)
        .join('\n'),
      buttons: [
        ...(whole ? here.slice(0, 3).map((a) => ({ id: answerId(a), label: visible(a.label) })) : []),
        { id: 'why', label: s('factory.feed.why') },
      ],
    }
  }
  const nameOf = (id: ProjectId) => o.line.projects().find((p) => p.id === id)?.name
  function whyOf(kind: BotKind, i: FactoryItem, f: Foreman): Outbound {
    const n = needOf(i),
      who = (name: string, text: string) => `**${plain(name)}:** ${plain(text)}`,
      builder = t('foreman.from.builder')
    const all = [
      ...(n?.kind === 'question'
        ? [who(builder, n.text)]
        : n?.kind === 'dispute'
          ? [who(builder, `${n.text} ${n.why}`)]
          : n?.kind === 'hold' && !f.guard && !isReviewFail(n.why)
            ? [who(t('foreman.from.line'), whyLine(n.why))]
            : []),
      ...f.quotes.map((q) => who(q.who, `«${q.text}»`)),
      ...(f.views?.rows.map((v) => who([v.who, v.pick].filter(Boolean).join(' · '), v.text)) ?? []),
    ].join('\n\n')
    return {
      text: all.slice(0, mail.max(kind).maxText) || say(kind, 'foreman.past.none'),
      note: [say(kind, 'foreman.name'), nameOf(i.project)].filter(Boolean).join(' · '),
    }
  }
  const inTheirs = <T>(kind: BotKind, f: () => T) => inLang(langOf(mail.langOf(kind)), f)

  // The card stays, its buttons go.
  function close(r: Row, note: string) {
    done(r)
    const m = mail.body(r.kind, keyOf(r))
    if (!m) return
    const { buttons: _, ...left } = m
    mail.put(r.kind, keyOf(r), placeOf(r), { ...left, note: [left.note?.split('\n')[0], note].join('\n') })
  }
  function ask(kind: BotKind, i: FactoryItem, wait: string, advice: number) {
    const f = foremanOf(i),
      home = mail.home(kind)
    if (!f?.plain || !home) return
    if (find('kind = ? AND project = ? AND key = ? AND wait = ? AND advice = ?', kind, i.project, i.key, wait, advice))
      return
    const was = find('kind = ? AND project = ? AND key = ? AND wait = ?', kind, i.project, i.key, wait),
      root = was ? was.root || was.id : 0
    const { lastInsertRowid } = db
      .query('INSERT INTO bot_cards (kind, project, key, wait, advice, root) VALUES (?, ?, ?, ?, ?, ?)')
      .run(kind, i.project, i.key, wait, advice, root)
    const r = find('id = ?', Number(lastInsertRowid))!,
      place = placeOf(r)
    mail.put(kind, keyOf(r), place, shown(kind, i, f, f.plain, place))
  }

  // What waits now, against what the messenger shows.
  function look() {
    const all = o.kinds()
    for (const kind of all.filter((k) => !o.on(k))) db.query('DELETE FROM bot_cards_on WHERE kind = ?').run(kind)
    const kinds = all.filter((k) => o.on(k) && mail.home(k))
    for (const kind of kinds) {
      db.query('INSERT OR IGNORE INTO bot_cards_on (kind, since) VALUES (?, ?)').run(kind, Date.now())
      const { since } = db.query<{ since: number }, Bind>('SELECT since FROM bot_cards_on WHERE kind = ?').get(kind)!
      for (const { id: project } of o.line.projects()) {
        const items = o.line.items(project),
          open = db
            .query<Row, Bind>('SELECT * FROM bot_cards WHERE kind = ? AND project = ? AND NOT done')
            .all(kind, project)
        inTheirs(kind, () =>
          db.transaction(() => {
            for (const r of open) {
              const i = items.find((x) => x.key === r.key),
                n = i && needOf(i),
                a = n && 'advice' in n ? n.advice : undefined
              if (stands(r, i) || (n?.id === r.wait && a?.state === 'asked')) continue
              close(
                r,
                n?.id === r.wait && a
                  ? say(kind, 'bot.newer')
                  : say(kind, 'bot.decidedThere', { at: o.clock(kind, Date.now()) }),
              )
            }
            for (const i of items) {
              const n = needOf(i),
                a = n && 'advice' in n ? n.advice : undefined
              if (n?.id !== undefined && a?.state === 'ready' && (a.at ?? 0) >= since) ask(kind, i, n.id, a.id)
            }
          })(),
        )
      }
    }
  }
  let rev = -1,
    lookedAt = 0

  // Sends the human's answer; the card is closed first, so that no look says that duckdock did it.
  async function send(r: Row, answer: string, ts: number, go: () => unknown) {
    done(r, 2)
    try {
      await go()
    } catch (e) {
      done(r, 0)
      throw e
    }
    close(r, say(r.kind, 'bot.you', { answer: plain(answer), at: o.clock(r.kind, ts) }))
  }
  const stale = (kind: BotKind, e: Inbound) => {
    mail.put(kind, `re:${e.id}`, e.place, { text: say(kind, 'bot.changed') })
    look()
  }

  return {
    look,
    // Often: it looks only once the factory wrote something, or a minute after.
    tick() {
      const now = o.line.rev()
      if (now === rev && Date.now() - lookedAt < LOOK_MS) return
      if (!o.kinds().length) return
      rev = now
      lookedAt = Date.now()
      look()
    },
    // The newest card of the thread that the place is.
    at(kind: BotKind, p: Place) {
      const id = PART.exec(mail.sent(kind, p.thread)?.key ?? '')?.[1],
        r = id ? find('kind = ? AND id = ?', kind, Number(id)) : null
      return r && find('kind = ? AND (id = ?2 OR root = ?2)', kind, r.root || r.id)
    },
    // Its question still waits, with this advice or a newer one.
    open: (r: Row) => {
      const i = itemOf(r)
      return !!i && needOf(i)?.id === r.wait
    },
    // The human's own words under a card: to the builder who asked, else to the foreman, who is asked by name too.
    // false: it still answers.
    async message(r: Row, e: Message, foreman = false): Promise<boolean> {
      const { kind } = r,
        ok = () => (mail.done(kind, e.id), true),
        no = (k: MsgKey) => (mail.put(kind, `re:${e.id}`, e.place, { text: say(kind, k) }), ok())
      if (!o.on(kind)) return no('bot.askThere')
      const i = itemOf(r)
      if (!i || needOf(i)?.id !== r.wait) return no('bot.cardClosed')
      try {
        if (needOf(i)?.kind === 'question' && !foreman)
          await send(r, e.text, e.at, () => o.line.act(actParams(i, { do: 'answer', text: e.text })))
        else await o.line.tell(askParams(i, e.text)) // its answer is a new card in this thread
      } catch (x) {
        if (isKind(x, 'busy')) return false
        if (!isKind(x, 'stale')) throw x
        stale(kind, e)
      }
      return ok()
    },
    async press(kind: BotKind, on: { key: string }, e: Extract<Inbound, { kind: 'press' }>) {
      const r = find('kind = ? AND id = ?', kind, Number(PART.exec(on.key)?.[1]))
      if (!r || r.done || on.key !== keyOf(r)) return
      const i = itemOf(r)
      if (!i || !stands(r, i)) return stale(kind, e)
      const place = placeOf(r),
        [f, m] = inTheirs(kind, () => {
          const x = foremanOf(i)
          return [x, x?.plain && shown(kind, i, x, x.plain, place)] as const
        })
      if (e.button === 'why') {
        if (f)
          mail.put(
            kind,
            `${keyOf(r)}:why`,
            place,
            inTheirs(kind, () => whyOf(kind, i, f)),
          )
        return
      }
      if (!o.on(kind)) return close(r, say(kind, 'bot.askThere'))
      const a = f?.plain?.answers.find((x) => answerId(x) === e.button)
      if (!a || !m?.buttons?.some((b) => b.id === e.button)) return stale(kind, e)
      const { send: x } = a
      try {
        await send(r, a.label, e.at, () =>
          x.do === 'tell' ? o.line.tell(askParams(i, x.text, x.pick)) : o.line.act(actParams(i, x)),
        )
      } catch (err) {
        if (!isKind(err, 'stale')) throw err
        stale(kind, e)
      }
    },
    drop(kind: BotKind) {
      for (const x of ['bot_cards', 'bot_cards_on']) db.query(`DELETE FROM ${x} WHERE kind = ?`).run(kind)
    },
  }
}

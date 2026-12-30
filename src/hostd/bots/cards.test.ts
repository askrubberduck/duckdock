import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'

import { createMockClient } from '../../client/mock.ts'
import { t } from '../../i18n/index.ts'
import { type FactoryItem, needOf, type Params } from '../../protocol.ts'
import { cleanup, temp, until } from '../hostd-harness.ts'
import { secretStore } from '../settings/secrets.ts'
import { createBotCards } from './cards.ts'
import { mailTo } from './mail-fixture.ts'
import { mailPace } from './mail.ts'
import { fakeSlack, type Posted } from './slack-fixture.ts'

const pace = { ...mailPace }
afterEach(async () => {
  Object.assign(mailPace, pace)
  await cleanup()
})
const shown = (p: Posted) => JSON.stringify(p.blocks)

// Else a tap in the messenger takes work over its review, an old card's button decides what the human has not seen, or
// one acts after the human turned the switch off.
test("the foreman's cards: new questions alone, no way over the review, one act for what is shown, none once off", async () => {
  mailPace.firstMs = 20
  const slack = fakeSlack(),
    db = new Database(':memory:'),
    c = createMockClient(),
    acts: Params<'factory.act'>[] = [],
    [p] = await c.call('local', 'project.list', {})
  let on = false,
    items: FactoryItem[] = []
  const read = async () => ({ items } = await c.call('local', 'factory.list', {}))
  const mail = mailTo(db, secretStore(await temp(), 'bots.json'), (e) => {
    const said = e.kind === 'press' ? mail.sent('slack', e.message) : null,
      card = e.kind === 'message' ? cards.at('slack', e.place) : null
    if (e.kind === 'press') void (said && cards.press('slack', said, e))
    else if (card) void cards.message(card, e)
  })
  const cards = createBotCards({
    ...{ db, mail, on: () => on, kinds: () => ['slack'], clock: () => '14:02', say: (_, k, v) => t(k, v, 'en') },
    line: {
      projects: () => [{ id: p!.id, name: 'shop' }],
      rev: () => 0,
      items: (id) => items.filter((i) => i.project === id),
      act: (x) => (acts.push(x), c.call('local', 'factory.act', x)),
      tell: (x) => c.call('local', 'factory.foreman_ask', x),
    },
  })
  const adviceOf = (key: string) => {
    const n = needOf(items.find((i) => i.key === key)!)
    return n && 'advice' in n && n.advice ? { ...n.advice, wait: n.id } : undefined
  }
  const advice = async (key: string, id: number) => {
    await until(async () => {
      await read()
      const a = adviceOf(key)
      return a?.id === id && a.state === 'ready'
    })
    cards.look()
  }
  const ask = (key: string, text: string) => {
    const a = adviceOf(key)!
    return c.call('local', 'factory.foreman_ask', { project: p!.id, key, wait: a.wait, advice: a.id, text })
  }
  const slow = (x: Posted) => shown(x).includes('Is a slow export good enough')
  try {
    await mail.connect('slack', { SLACK_BOT_TOKEN: 'bot', SLACK_APP_TOKEN: 'app' }, 'en')
    await until(() => mail.list()[0]?.health === 'live', 10_000, 'a live bot')
    slack.say(mail.link('slack').code)
    await slack.posted((x) => /linked/.test(x.text))
    await read()
    cards.look()
    on = true
    cards.look() // what waited before the switch stays in duckdock
    await ask('ENG-161', 'Does it matter?')
    await advice('ENG-161', 2)
    const one = await slack.posted(slow)
    expect(slack.posts.length).toBe(2)
    expect(shown(one)).toContain('Read the rows in one query') // what the button sends to the agent
    expect(shown(one)).toContain('“Yes, ship it slow”: only in duckdock')
    expect(() => slack.press(one, 'Yes, ship it slow')).toThrow('no button')

    // the human's own words: a new card in the same thread, and the first one's button decides nothing
    const old = structuredClone(one)
    slack.say('Can it wait?', { thread: one.ts })
    await advice('ENG-161', 3)
    const two = await slack.posted((x) => x.thread === one.ts && slow(x))
    await until(() => !shown(one).includes('"button"'))
    slack.press(old, 'No, make it fast')

    // it changed in duckdock, and the card does not know yet
    await ask('ENG-161', 'And later?')
    await advice('ENG-161', 4)
    const three = await slack.posted((x) => x.thread === one.ts && x !== two && slow(x))
    await ask('ENG-161', 'And then?')
    await read()
    slack.press(three, 'No, make it fast')
    await slack.posted((x) => /button did not work/.test(x.text))
    await advice('ENG-161', 5)
    const four = await slack.posted((x) => x.thread === one.ts && x !== two && x !== three && slow(x))

    on = false
    slack.press(four, 'No, make it fast')
    await until(() => /Answer in duckdock/.test(shown(four)))
    expect(acts).toEqual([])

    on = true
    cards.look()
    await ask('ENG-161', 'Now?')
    await advice('ENG-161', 6)
    const five = await slack.posted((x) => ![two, three, four].includes(x) && x.thread === one.ts && slow(x))
    slack.press(five, 'No, make it fast')
    slack.press(five, 'No, make it fast')
    await until(() => /You: No, make it fast, 14:02/.test(shown(five)))
    expect(acts).toMatchObject([{ key: 'ENG-161', act: { do: 'rework' } }])

    // a builder's question takes the human's own words as its answer
    await ask('ENG-166', 'Who reads it?')
    await advice('ENG-166', 4)
    const q = await slack.posted((x) => /old importers/.test(shown(x)))
    slack.say('Only until May', { thread: q.ts })
    await until(() => /You: Only until May/.test(shown(q)))
    expect(acts.slice(1)).toMatchObject([{ key: 'ENG-166', act: { do: 'answer', text: 'Only until May' } }])
  } finally {
    mail.stop()
    slack.stop()
  }
})

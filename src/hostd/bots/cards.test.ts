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

// Else an old card's button decides what the human has not seen, or
// one acts after the human turned the switch off.
test("the foreman's cards: new questions alone, one act for what is shown, none once off", async () => {
  mailPace.firstMs = 20
  const slack = fakeSlack(),
    db = new Database(':memory:'),
    c = createMockClient(),
    acts: Params<'factory.act'>[] = [],
    told: string[] = [], // what went to the foreman from the messenger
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
      tell: (x) => (told.push(x.text), c.call('local', 'factory.foreman_ask', x)),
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
  const asks = (x: Posted) => shown(x).includes('Where does the session store go')
  try {
    await mail.connect('slack', { SLACK_BOT_TOKEN: 'bot', SLACK_APP_TOKEN: 'app' }, 'en')
    await until(() => mail.list()[0]?.health === 'live', 10_000, 'a live bot')
    slack.say(mail.link('slack').code)
    await slack.posted((x) => /linked/.test(x.text))
    await read()
    cards.look()
    on = true
    cards.look() // what waited before the switch stays in duckdock
    await ask('FP-1', 'Does it matter?')
    await advice('FP-1', 5)
    const one = await slack.posted(asks)
    expect(slack.posts.length).toBe(2)
    expect(shown(one)).toContain('go? Into its own module') // what the button sends to the agent

    // the human's own words: a new card in the same thread, and the first one's button decides nothing
    const old = structuredClone(one)
    slack.say('Can it wait?', { thread: one.ts })
    await advice('FP-1', 6)
    const two = await slack.posted((x) => x.thread === one.ts && asks(x))
    await until(() => !shown(one).includes('"button"'))
    slack.press(old, 'Into its own module')

    // it changed in duckdock, and the card does not know yet
    await ask('FP-1', 'And later?')
    await advice('FP-1', 7)
    const three = await slack.posted((x) => x.thread === one.ts && x !== two && asks(x))
    await ask('FP-1', 'And then?')
    await read()
    slack.press(three, 'Into its own module')
    await slack.posted((x) => /button did not work/.test(x.text))
    await advice('FP-1', 8)
    const four = await slack.posted((x) => x.thread === one.ts && x !== two && x !== three && asks(x))

    on = false
    slack.press(four, 'Into its own module')
    await until(() => /Answer in duckdock/.test(shown(four)))
    expect(told).toEqual(['Can it wait?'])

    on = true
    cards.look()
    await ask('FP-1', 'Now?')
    await advice('FP-1', 9)
    const five = await slack.posted((x) => ![two, three, four].includes(x) && x.thread === one.ts && asks(x))
    slack.press(five, 'Into its own module')
    slack.press(five, 'Into its own module')
    await until(() => /You: Into its own module, 14:02/.test(shown(five)))
    expect(told).toEqual(['Can it wait?', 'Into its own module'])

    // a builder's question takes the human's own words as its answer
    await ask('ENG-166', 'Who reads it?')
    await advice('ENG-166', 4)
    const q = await slack.posted((x) => /old importers/.test(shown(x)))
    slack.say('Only until May', { thread: q.ts })
    await until(() => /You: Only until May/.test(shown(q)))
    expect(acts).toMatchObject([{ key: 'ENG-166', act: { do: 'answer', text: 'Only until May' } }])
  } finally {
    mail.stop()
    slack.stop()
  }
})

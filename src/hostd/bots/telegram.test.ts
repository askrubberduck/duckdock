import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'

import type { Inbound } from '../../messengers/port.ts'
import { cleanup, temp, until } from '../hostd-harness.ts'
import { secretStore } from '../settings/secrets.ts'
import { mailTo } from './mail-fixture.ts'
import { mailPace } from './mail.ts'
import { fakeTelegram, TELEGRAM_TOKEN } from './telegram-fixture.ts'

const pace = { ...mailPace }
afterEach(async () => {
  Object.assign(mailPace, pace)
  await cleanup()
})

// Else a task from the time that hostd was down is lost or done twice, a reply starts another chat, or a command shows
// other than it is.
test('Telegram: each message once and in order, a reply finds its dialog, a command shows to the letter', async () => {
  mailPace.firstMs = 20
  const telegram = fakeTelegram(),
    db = new Database(':memory:'),
    tokens = secretStore(await temp(), 'bots.json'),
    heard: Inbound[] = []
  let on = true
  const make = () =>
    mailTo(
      db,
      tokens,
      (e) => heard.push(e),
      () => on,
    )
  let mail = make()
  const next = async (n: number) => (await until(() => heard.length >= n), heard[n - 1]!)
  try {
    await expect(mail.connect('telegram', { TELEGRAM_BOT_TOKEN: '1:x' }, 'en')).rejects.toThrow(/Unauthorized/)
    await mail.connect('telegram', { TELEGRAM_BOT_TOKEN: TELEGRAM_TOKEN }, 'en')
    telegram.say('/start') // the bot opened by its name alone is no task
    const start = `/start ${mail.link('telegram').code}`
    telegram.say(start)
    await telegram.posted((p) => /linked/.test(p.body.text))
    expect(mail.list()[0]).toMatchObject({ name: 'quack_bot', account: '7' })

    telegram.say(start) // pressed again: no task
    const task = telegram.say('task')
    const { place } = await next(1)
    expect(place).toEqual({ channel: '7', thread: `7/${task}`, by: 'reply' })
    const code = '`````' + ' ||; rm -rf ~ #|| <b>'
    mail.put('telegram', 'a', place, { text: 'may run', code, buttons: [{ id: 'yes', label: 'Allow', look: 'yes' }] })
    const a = await telegram.posted((p) => p.body.reply_parameters?.message_id === task)
    expect(a.body.text).toBe('may run\n\n<pre>````` ||; rm -rf ~ #|| &lt;b&gt;</pre>')
    const more = telegram.say('more', { to: a.id })
    telegram.say('and more', { to: more })
    telegram.press(a, 'Allow', 8)
    telegram.press(a, 'Allow')
    telegram.say('in a topic', { topic: 5 })
    await next(5)
    expect(heard.map((e) => (e.kind === 'message' ? e.text : e.button)).sort()).toEqual(
      ['task', 'more', 'and more', 'yes', 'in a topic'].sort(),
    )
    expect(heard.slice(1).filter((e) => e.place.thread === place.thread)).toHaveLength(3)
    mail.put(
      'telegram',
      'b',
      { channel: '7', thread: '5', by: 'write' },
      {
        text: '# Head\n**b** `c<` ![x](https://a.b/?d=1) <img src="https://a.b">\n```sh\n**d**\n```\n\\`<details>\\`',
      },
    )
    const b = await telegram.posted((p) => p.body.message_thread_id === 5)
    expect(b.body.text).toBe(
      '<b>Head</b>\n<b>b</b> <code>c&lt;</code> !<a href="https://a.b/?d=1">x</a> &lt;img src=&quot;https://a.b&quot;&gt;\n'
        + '<pre><code class="language-sh">**d**</code></pre>\n\\<code>&lt;details&gt;\\</code>',
    )

    // a long text that the human's app cut in two is one dialog; what came while hostd was away comes once, in order
    telegram.say('x'.repeat(4096))
    telegram.say('its end')
    expect((await next(7)).place).toEqual((await next(6)).place)
    mail.stop()
    for (const x of ['one', 'two', 'three']) telegram.say(x)
    mail = make()
    mail.start()
    await next(10)
    telegram.say('last')
    await next(11)
    expect(heard.slice(7).map((e) => e.kind === 'message' && e.text)).toEqual(['one', 'two', 'three', 'last'])

    // a tap while the bots were off in Labs allows nothing once they are on
    on = false
    mail.turned()
    telegram.press(a, 'Allow')
    on = true
    mail.turned()
    await until(() => mail.list()[0]!.health === 'live')
    telegram.say('on again')
    expect(await next(12)).toMatchObject({ text: 'on again' })
  } finally {
    mail.stop()
    telegram.stop()
    db.close()
  }
})

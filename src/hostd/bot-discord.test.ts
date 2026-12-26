import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'

import type { Inbound } from '../bot-port.ts'
import { createBotMail, mailPace } from './bot-mail.ts'
import { fakeDiscord } from './discord-fixture.ts'
import { cleanup, temp, until } from './hostd-harness.ts'
import { secretStore } from './secrets.ts'

const pace = { ...mailPace }
afterEach(async () => {
  Object.assign(mailPace, pace)
  await cleanup()
})

// Else a reply starts another chat in place of the one that it is to, or what the human wrote during a lost connection
// is gone.
test('Discord: a reply finds its dialog, a channel gets a thread, a cut loses nothing', async () => {
  mailPace.firstMs = 20
  const discord = fakeDiscord(),
    db = new Database(':memory:'),
    heard: Inbound[] = []
  const mail = createBotMail({
    db,
    tokens: secretStore(await temp(), 'bots.json'),
    redact: (s) => s,
    changed() {},
    got(kind) {
      for (const e of mail.undone(kind)) {
        heard.push(e)
        mail.done(kind, e.id)
      }
    },
  })
  const next = async (n: number) => (await until(() => heard.length >= n), heard[n - 1]!)
  try {
    await expect(mail.connect('discord', { DISCORD_BOT_TOKEN: 'x' }, 'en')).rejects.toThrow(/401/)
    await mail.connect('discord', { DISCORD_BOT_TOKEN: 'bot' }, 'en')
    await until(() => mail.list()[0]?.health === 'live')
    discord.say(mail.link('discord').code)
    await discord.posted((p) => /linked/.test(p.body.content))

    // a direct channel: a reply to the bot, then one to the human's own words, are the same dialog; a plain one is new
    const task = discord.say('task')
    const { place } = await next(1)
    expect(place).toEqual({ channel: 'DM', thread: task, by: 'reply' })
    mail.put('discord', 'a', place, {
      text: 'open ||hidden|| `a || b`',
      code: 'x ````` y',
      note: 'my_host',
      buttons: [{ id: 'stop', label: 'Stop' }],
    })
    const a = await discord.posted((p) => p.body.message_reference?.message_id === task)
    expect(a.body.content).toBe(
      'open \\|\\|hidden\\|\\| `a || b`\n```\nx `\u200b`\u200b`\u200b`\u200b` y\n```\n-# my\\_host',
    )
    expect(a.body.allowed_mentions).toEqual({ parse: [] })
    const more = discord.say('more', { to: a.id })
    discord.say('and more', { to: more })
    discord.press(a, 'Stop', 'EVE')
    discord.press(a, 'Stop')
    discord.say('another')
    await next(5)
    expect(heard.slice(1, 4).map((e) => e.place)).toEqual([place, place, place])
    expect(heard[4]!.place.thread).not.toBe(task)

    // a channel: the first answer opens a thread, and what is written in it comes back to it
    const dev = discord.say('fix it', { at: 'dev' }),
      at = (await next(6)).place
    mail.put('discord', 'b', at, { text: 'working' })
    expect((await discord.posted((p) => p.body.content === 'working')).channel).toBe(dev)
    expect(discord.threads.get(dev)).toBe('fix it')
    discord.say('go on', { at: 'thread', thread: dev })
    expect(await next(7)).toMatchObject({ text: 'go on', place: at })

    // the connection breaks: the session goes on, and what came meanwhile comes once
    discord.cut()
    discord.say('meanwhile', { at: 'dev' })
    expect(await next(8)).toMatchObject({ text: 'meanwhile' })
    await until(() => mail.list()[0]!.health === 'live')
    discord.say('last')
    await next(9)
    expect(discord.logins).toEqual([2, 6])
    expect(heard).toHaveLength(9)
  } finally {
    mail.stop()
    discord.stop()
    db.close()
  }
})

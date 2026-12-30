import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'

import { cleanup, temp, until } from '../hostd-harness.ts'
import { secretStore } from '../settings/secrets.ts'
import { mailTo } from './mail-fixture.ts'
import { mailPace } from './mail.ts'
import { fakeSlack } from './slack-fixture.ts'

const pace = { ...mailPace }
afterEach(async () => {
  Object.assign(mailPace, pace)
  await cleanup()
})

// Else a stranger in the workspace gives the human's agent orders, or a task is lost or done twice.
test('only the linked account is heard, each message once, whatever the connection and Slack do', async () => {
  mailPace.firstMs = 20
  const slack = fakeSlack(),
    db = new Database(':memory:'),
    tokens = secretStore(await temp(), 'bots.json')
  let broken = false
  const heard: string[] = []
  const make = () => mailTo(db, tokens, (e) => !broken && heard.push(e.kind === 'message' ? e.text : e.button))
  let mail = make()
  const live = () => until(() => mail.list()[0]?.health === 'live', 10_000, 'a live bot')
  try {
    await expect(mail.connect('slack', { SLACK_BOT_TOKEN: 'x', SLACK_APP_TOKEN: 'app' }, 'en')).rejects.toThrow(
      /invalid_auth/,
    )
    expect(mail.list()).toEqual([])
    await mail.connect('slack', { SLACK_BOT_TOKEN: 'bot', SLACK_APP_TOKEN: 'app' }, 'en')
    await live()

    // the code links whoever has it; a stranger's guesses end it
    const wrong = (code: string) => (code === '000000' ? '000001' : '000000')
    const lost = mail.link('slack').code
    for (let i = 0; i < 5; i++) slack.say(wrong(lost), { user: 'UEVE' })
    slack.say(lost, { user: 'UEVE' })
    await until(() => !slack.owed.size)
    expect(mail.list()[0]!.account).toBeUndefined()
    slack.say(mail.link('slack').code)
    await slack.posted((p) => /linked/.test(p.text))
    expect(mail.list()[0]).toMatchObject({ name: 'quack', space: 'Pond', account: 'UME' })

    const at = slack.say('first')
    slack.say('first', { at }) // delivered again
    slack.say('rm -rf', { user: 'UEVE' })
    slack.say('mention', { dm: false })
    await until(() => heard.length >= 2 && !slack.owed.size)
    expect(heard).toEqual(['first', 'mention'])

    // hostd dies with a message that nobody dealt with; another comes while it is away, with no socket to take it,
    // and Slack does not answer at first, then has lost a thread
    broken = true
    slack.say('kept')
    await until(() => !slack.owed.size)
    mail.stop()
    await until(() => !slack.sockets.size)
    slack.say('while away')
    slack.owed.clear()
    slack.refuse('conversations.history', () => new Response('oops', { status: 502 }))
    slack.refuse('conversations.replies', () => Response.json({ ok: false, error: 'thread_not_found' }))
    broken = false
    mail = make()
    mail.start()
    await until(() => heard.length >= 4)
    expect(heard).toEqual(['first', 'mention', 'kept', 'while away'])

    // a limit, an answer that never came, a refused message: each in its turn, and the last holds up nothing
    const place = { channel: 'DME', thread: at, by: 'write' as const }
    slack.refuse('chat.postMessage', () => new Response('', { status: 429, headers: { 'retry-after': '0.05' } }))
    slack.refuse('chat.postMessage', () => new Response('oops', { status: 502 }))
    mail.put('slack', 'a', place, { text: 'working' })
    const a = await slack.posted((p) => p.text === 'working')
    expect(JSON.stringify(a.blocks)).toContain('Possibly a repeat')
    slack.refuse('chat.postMessage', () => Response.json({ ok: false, error: 'is_archived' }))
    mail.put('slack', 'bad', place, { text: 'nobody reads it' })
    mail.put('slack', 'a', place, { text: 'done <!channel>', buttons: [{ id: 'x', label: 'More' }] })
    await until(() => a.edits)
    expect(mail.list()[0]!.unsent).toBe(1) // else what the messenger refused is lost in silence
    expect(JSON.stringify(a.blocks)).not.toContain('<!')
    slack.press(a, 'More', 'UEVE')
    slack.press(a, 'More')
    await until(() => heard.length >= 5 && !slack.owed.size)
    expect(heard.slice(4)).toEqual(['x'])
    expect(slack.posts.filter((p) => p.thread === at)).toHaveLength(1)

    // revoked tokens end it, and only new ones begin it again
    slack.refuse('auth.test', () => Response.json({ ok: false, error: 'token_revoked' }))
    slack.cut()
    await until(() => mail.list()[0]!.health === 'refused')
    await mail.connect('slack', { SLACK_BOT_TOKEN: 'bot', SLACK_APP_TOKEN: 'app' }, 'en')
    await live()
    expect(mail.list()[0]!.account).toBe('UME')
    mail.remove('slack')
    expect([mail.list(), tokens.list()]).toEqual([[], []])
  } finally {
    mail.stop()
    slack.stop()
    db.close()
  }
})

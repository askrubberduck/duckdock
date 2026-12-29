import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { asHelperId } from '../ids.ts'
import type { AdapterFactory, Bot, Helper, Project, Result, Session, SessionEvent, SessionId } from '../protocol.ts'
import { type AskEvent, askOut } from './bot-asks.ts'
import { mailPace } from './bot-mail.ts'
import { pieces } from './bot-talk.ts'
import { git } from './git.ts'
import { cleanup, client, repo, start, temp, until } from './hostd-harness.ts'
import { fakeSlack, type Posted } from './slack-fixture.ts'

const pace = { ...mailPace }
afterEach(async () => {
  Object.assign(mailPace, pace)
  await cleanup()
})

type Client = Awaited<ReturnType<typeof client>>
const labs = (c: Client, bots: boolean) => c.call('settings.labs', { board: true, artifacts: true, bots })
// A host with projects of these names, and a linked messenger of the bot Duck.
async function rig(names: string[], own: Partial<Helper> = {}, adapter?: AdapterFactory) {
  mailPace.firstMs = 20
  const slack = fakeSlack(),
    home = await temp(),
    s = await start(home, adapter),
    c = await client(s.path)
  for (const name of names) {
    const path = await repo({ '.gitignore': 'fake.txt\n' }, join(await temp(), name))
    await git(path, ['remote', 'add', 'origin', `https://example.com/team/${name}.git`])
    await c.call<Project>('project.add', { path })
  }
  const duck: Helper = {
    ...{
      id: asHelperId(crypto.randomUUID()),
      name: 'Duck',
      prompt: 'You help.',
      agent: 'claude',
      permission: 'bypass',
    },
    ...own,
  }
  await c.call('helper.put', { helper: duck })
  await c.call('bot.connect', {
    kind: 'slack',
    tokens: { SLACK_BOT_TOKEN: 'bot', SLACK_APP_TOKEN: 'app' },
    lang: 'en',
  })
  const { code } = await c.call<Result<'bot.link'>>('bot.link', { kind: 'slack' })
  await until(async () => (await c.call<{ bots: Bot[] }>('bot.list')).bots[0]?.health === 'live')
  slack.say(code)
  await slack.posted((p) => /linked/.test(p.text))
  // Slack shows a message before hostd hears its id: a tap in between is on no message, which no human is quick enough for.
  const known = async (p: Posted) => {
    const db = new Database(join(home, 'state.db'), { readonly: true })
    try {
      await until(() => db.query('SELECT 1 FROM bot_out WHERE message = ?').get(p.ts))
    } finally {
      db.close()
    }
  }
  const press = async (...x: Parameters<typeof slack.press>) => (await known(x[0]), slack.press(...x))
  return { slack, home, s, c, duck, known, press }
}
const chats = (c: Client) => c.call<Session[]>('session.list')
const shown = (p: Posted) => JSON.stringify(p.blocks)

// Else words go to the wrong bot, an answer is lost or said twice, or what the human says in duckdock leaks.
test('one messenger has every bot’s conversation: each is signed, words go to whom they name or answer', async () => {
  const tokens = new Map<string, string>()
  const { slack, home, s, c, duck } = await rig(['app'], {}, async (o) => {
    if (o.instructions?.includes('You edit.')) tokens.set('Editor', o.mcp!.env.DUCKDOCK_MCP_TOKEN!)
    const a = await fake(o),
      send = a.send.bind(a)
    a.send = (text, images) => send(text.includes('!edit x') ? '!edit x' : text, images) // out of the task's frame
    return a
  })
  const editor = asHelperId(crypto.randomUUID())
  await c.call('helper.put', {
    helper: { id: editor, name: 'Editor', prompt: 'You edit.', agent: 'claude', permission: 'bypass' },
  })
  const talks = async (x = c) => (await chats(x)).filter((y) => y.talk && !y.archivedAt)
  try {
    const at = slack.say('@Duck fix the login')
    await slack.posted((p) => p.thread === at && p.text === '**Duck**\n\necho: fix the login')
    const two = slack.say('@Editor collect the notes')
    await slack.posted((p) => p.thread === two && p.text === '**Editor**\n\necho: collect the notes')
    slack.say('and the bills', { thread: two })
    await slack.posted((p) => p.thread === two && p.text.endsWith('echo: and the bills'))
    slack.say('and a test', { thread: at })
    await slack.posted((p) => p.thread === at && p.text === '**Duck**\n\necho: and a test')
    const three = slack.say('and now') // no name, no thread: to the last one
    await slack.posted((p) => p.thread === three && p.text.startsWith('**Duck**'))
    const [mine] = (await talks()).filter((x) => x.helper === duck.id)
    expect((await talks()).length).toBe(2)

    // the talk in duckdock stays there
    const ends = async (id: SessionId) =>
      (await c.call<SessionEvent[]>('session.events', { session: id, since: 0 })).filter((e) => e.type === 'turn_end')
        .length
    const n = await ends(mine!.id)
    await c.call('session.send', { session: mine!.id, text: 'from the desk' })
    await until(async () => (await ends(mine!.id)) > n)

    // a task's question comes signed, and the answer to it goes to the task
    const task = await c.call<Session>('helper.agent_task', {
      ...{ token: tokens.get('Editor'), where: 'app', title: 'The bills', prompt: '!edit x' },
    })
    const go = await slack.posted((p) => /Go on\?/.test(p.text))
    expect(go.text).toContain('Editor · The bills')
    slack.say('yes', { thread: go.ts })
    await until(() => /Your answer: yes/.test(shown(go)))
    await until(async () => (await chats(c)).find((x) => x.id === task.id)?.status === 'idle')
    expect(slack.posts.some((p) => p.text.includes('from the desk'))).toBe(false)
    await slack.posted((p) => !p.thread && p.text.startsWith('**Editor**\n\necho: ')) // what it says of the task's end

    // hostd starts again: nothing is said twice
    await s.stop()
    const c2 = await client((await start(home)).path)
    await until(async () => (await c2.call<{ bots: Bot[] }>('bot.list')).bots[0]?.health === 'live')
    const before = slack.posts.length
    slack.say('are you there', { thread: at })
    await slack.posted((p) => p.text.endsWith('echo: are you there'))
    expect([slack.posts.length, (await talks(c2)).length]).toEqual([before + 1, 2])

    // off in the Labs: nobody listens, and what was written meanwhile starts nothing later
    await labs(c2, false)
    slack.say('a new one')
    await Bun.sleep(200)
    await labs(c2, true)
    await until(async () => (await c2.call<{ bots: Bot[] }>('bot.list')).bots[0]?.health === 'live')
    await Bun.sleep(1100) // Slack's clock and ours may differ by a tick
    slack.say('Editor: go on')
    await slack.posted((p) => p.text === '**Editor**\n\necho: go on')
    expect(slack.posts.length).toBe(before + 2)

    slack.say('Foreman, what waits?', { thread: at }) // in the thread of another too
    await slack.posted((p) => p.thread === at && /factory is off/.test(p.text))
    for (const id of [duck.id, editor]) await c2.call('helper.remove', { id })
    slack.say('anyone')
    await slack.posted((p) => /no bots on this host/.test(p.text))
  } finally {
    slack.stop()
  }
})

// Else an agent acts on the word of a stranger, or on one that the human gave for something else or did not see whole.
test('an approval counts only from the human, for what the message shows whole; the first answer wins', async () => {
  const { slack, c, press } = await rig(['app'], { permission: 'ask' })
  const ask = (n: number) =>
    until(() => slack.posts.filter((p) => /Needs your approval/.test(p.text))[n], 10_000, 'an ask')
  try {
    const at = slack.say('push it\u202e\u200b'),
      first = await ask(0),
      [chat] = await chats(c),
      status = async () => (await chats(c)).find((x) => x.id === chat!.id)!.status
    expect(shown(first)).toContain('push it\\\\u202e\\\\u200b')
    await press(first, 'Allow', 'UEVE')
    await until(() => !slack.owed.size)
    expect(await status()).toBe('needs-approval')
    await press(first, 'Allow')
    await until(() => /You allowed it/.test(shown(first)))
    expect(shown(first)).not.toContain('button')

    // allowed at the desk: the buttons go here too, and a late tap on the old message answers nothing new
    const stale = structuredClone(first)
    slack.say('second', { thread: at })
    const second = await ask(1)
    await press({ ...stale, blocks: second.blocks }, 'Allow')
    await until(() => !slack.owed.size)
    expect(await status()).toBe('needs-approval')
    const es = await c.call<SessionEvent[]>('session.events', { session: chat!.id, since: 0 }),
      open = es.findLast((e) => e.type === 'approval_request')!
    await c.call('session.approve', { session: chat!.id, id: open.id, decision: 'allow' })
    await until(() => /Allowed in duckdock/.test(shown(second)))

    // a character or a line of a plan that a messenger would not show: it shows
    const out = (tool: string, input: unknown) => {
      const m = askOut(
        { type: 'approval_request', id: 'x', tool, input } as AskEvent,
        { maxText: 5000, maxCode: 2000, approve: true, by: 'write' },
        (k) => k,
      )
      return [m.code, m.buttons?.some((b) => b.id === 'yes')]
    }
    expect(out('Bash', { command: 'a\u3164\u{e0041}' })).toEqual(['a\\u3164\\u{e0041}', true])
    expect(out('ExitPlanMode', { plan: 'tidy' })).toEqual([undefined, true])
    expect(out('ExitPlanMode', { plan: 'tidy', more: 'push' })).toEqual(['more: push', true])
    for (const plan of [
      'tidy\n[//]: # (push)',
      'tidy <!-- push -->',
      'tidy [it](https://x "push")',
      'ti\u202edy',
      'tidy `` ` ||push||',
    ])
      expect(out('ExitPlanMode', { plan })).toEqual([`plan: ${plan.replace('\u202e', '\\u202e')}`, true])

    // too long to show whole: no Allow; and none at all once the human turned it off
    slack.say('x'.repeat(5000), { thread: at })
    const long = await ask(2)
    expect(shown(long)).toContain('cannot show the whole action')
    expect(() => slack.press(long, 'Allow')).toThrow('no button')
    await press(long, 'Decline')
    await until(() => /You declined it/.test(shown(long)))
    slack.say('third', { thread: at })
    const third = await ask(3)
    await c.call('bot.set', { kind: 'slack', approve: false, foreman: true })
    await press(third, 'Allow')
    await until(() => /Answer in duckdock/.test(shown(third)))
    expect(await status()).toBe('needs-approval')
  } finally {
    slack.stop()
  }
})

test('a long answer is cut between lines, and a code block that a cut goes through stays one', () => {
  const text = `Look:\n\`\`\`ts\n${'const x = 1\n'.repeat(60)}\`\`\`\nThat is all.`
  const cut = pieces(text, 300)
  expect(cut.every((p) => p.length <= 300 && (p.match(/^```/gm)?.length ?? 0) % 2 === 0)).toBe(true)
  expect(cut.join('\n').replace(/\n```\n```ts/g, '')).toBe(text)
})

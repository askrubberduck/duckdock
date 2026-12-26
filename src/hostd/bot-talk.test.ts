import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'

import { asAutomationId, asMachineId } from '../ids.ts'
import type { Automation, Bot, Project, Result, Session, SessionEvent } from '../protocol.ts'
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
const labs = (c: Client) => c.call('settings.labs', { board: true, artifacts: true, automations: true })
// A host with projects of these names, a linked bot and its automation.
async function rig(names: string[], action: Partial<Extract<Automation['action'], { kind: 'chat' }>> = {}) {
  mailPace.firstMs = 20
  const slack = fakeSlack(),
    home = await temp(),
    s = await start(home),
    c = await client(s.path)
  for (const name of names) {
    const path = await repo({ '.gitignore': 'fake.txt\n' }, join(await temp(), name))
    await git(path, ['remote', 'add', 'origin', `https://example.com/team/${name}.git`])
    await c.call<Project>('project.add', { path })
  }
  await labs(c)
  await c.call('bot.connect', {
    kind: 'slack',
    tokens: { SLACK_BOT_TOKEN: 'bot', SLACK_APP_TOKEN: 'app' },
    lang: 'en',
  })
  const { code } = await c.call<Result<'bot.link'>>('bot.link', { kind: 'slack' })
  await until(async () => (await c.call<{ bots: Bot[] }>('bot.list')).bots[0]?.health === 'live')
  slack.say(code)
  await slack.posted((p) => /linked/.test(p.text))
  const a: Automation = {
    id: asAutomationId(crypto.randomUUID()),
    name: 'From Slack',
    on: true,
    sources: [{ kind: 'bot', bot: 'slack', approve: true }],
    hosts: { kind: 'machines', ids: [asMachineId(crypto.randomUUID())] },
    places: names.map((n) => ({ kind: 'repo', origin: `https://example.com/team/${n}.git` })),
    action: { kind: 'chat', agent: 'claude', permission: 'bypass', prompt: '', ...action },
  }
  await c.call('automation.sync', { automations: [a] })
  return { slack, home, s, c, a }
}
const chats = (c: Client) => c.call<Session[]>('session.list')
const shown = (p: Posted) => JSON.stringify(p.blocks)
const inThread = (slack: ReturnType<typeof fakeSlack>, thread: string) => slack.posts.filter((p) => p.thread === thread)

// Else a task goes to the wrong project or chat, runs twice, or its answer is lost.
test('a thread is one chat: the project by a button, the answer, what the human adds, a stop, a restart', async () => {
  const { slack, home, s, c, a } = await rig(['app', 'site'], { prompt: 'Be brief.' })
  try {
    const at = slack.say('fix the login')
    const pick = await slack.posted((p) => p.thread === at && /In which project/.test(p.text))
    slack.press(pick, 'site')
    const card = await slack.posted((p) => p.thread === at && /Done/.test(p.text))
    const said = await slack.posted((p) => p.thread === at && /echo/.test(p.text))
    expect(said.text).toContain('Be brief.\n\nfix the login')
    expect(shown(card)).toMatch(/site · Claude Code/)
    expect(shown(pick)).not.toContain('button')
    slack.press({ ...pick, blocks: [{ elements: [{ text: { text: 'app' }, value: 'p0' }] }] }, 'app') // too late
    const [chat] = await chats(c)
    expect([(await chats(c)).length, chat!.title, chat!.workspace.archivedAt]).toEqual([1, 'fix the login', undefined])

    // the human goes on: in the thread, then in duckdock, whose turn stays there; then a slow turn that they stop
    slack.say('and a test', { thread: at })
    await slack.posted((p) => p.thread === at && p.text === 'echo: and a test')
    await c.call('session.send', { session: chat!.id, text: 'from the desk' })
    await until(
      async () =>
        (await c.call<SessionEvent[]>('session.events', { session: chat!.id, since: 0 })).filter(
          (e) => e.type === 'turn_end',
        ).length === 3,
    )
    slack.say('!edit x', { thread: at })
    const waits = await slack.posted((p) => p.thread === at && /Waits for you/.test(p.text))
    slack.press(waits, 'Stop')
    await until(() => /You stopped it/.test(waits.text))
    expect(inThread(slack, at).some((p) => p.text.includes('from the desk'))).toBe(false)
    expect((await chats(c)).length).toBe(1)

    // hostd starts again: nothing is said twice, and the thread is still that chat
    const before = slack.posts.length
    await s.stop()
    const c2 = await client((await start(home)).path)
    await labs(c2) // the harness starts without
    slack.say('are you there', { thread: at })
    await slack.posted((p) => p.text === 'echo: are you there')
    expect((await chats(c2)).length).toBe(1)
    expect(slack.posts.length).toBe(before + 2) // a card and an answer

    // off: the bot starts nothing and goes on with nothing
    await c2.call('automation.sync', { automations: [{ ...a, on: false }] })
    slack.say('more', { thread: at })
    slack.say('a new one')
    await until(() => slack.posts.filter((p) => /is off in duckdock/.test(p.text)).length === 2)
    expect((await chats(c2)).length).toBe(1)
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

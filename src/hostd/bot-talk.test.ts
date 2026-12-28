import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'

import { asAutomationId, asHelperId, asMachineId } from '../ids.ts'
import type { Automation, Bot, Helper, Project, Result, Session, SessionEvent } from '../protocol.ts'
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
// A host with projects of these names, and a linked messenger of the bot Duck; own: none yet, as a client before 0.16.0.
async function rig(names: string[], own: Partial<Helper> | null = {}) {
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
  if (own) await c.call('helper.put', { helper: duck })
  await c.call('bot.connect', {
    ...{ kind: 'slack', ...(own && { helper: duck.id }) },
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
const inThread = (slack: ReturnType<typeof fakeSlack>, thread: string) => slack.posts.filter((p) => p.thread === thread)

// Else a task goes to the wrong project or chat, runs twice, or its answer is lost.
test('a thread is one chat: the project by a button, the answer, what the human adds, a stop, a restart', async () => {
  const { slack, home, s, c, duck, known, press } = await rig(['app', 'site'])
  try {
    const at = slack.say('fix the login')
    const pick = await slack.posted((p) => p.thread === at && /Duck: in which project/.test(p.text))
    await press(pick, 'site')
    const card = await slack.posted((p) => p.thread === at && /Duck: done/.test(p.text))
    const said = await slack.posted((p) => p.thread === at && /echo/.test(p.text))
    expect(said.text).toBe('echo: fix the login')
    expect(shown(card)).toMatch(/site · Claude Code/)
    expect(shown(pick)).not.toContain('button')
    await press({ ...pick, blocks: [{ elements: [{ text: { text: 'app' }, value: 'p0' }] }] }, 'app') // too late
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
    const go = await slack.posted((p) => p.thread === at && /Go on\?/.test(p.text))
    await press(go, 'yes')
    await until(() => /Your answer: yes/.test(shown(go)))
    await until(() => !inThread(slack, at).some((p) => /Duck works(?! in)|waits for you/.test(p.text))) // the next card is another
    slack.say('!edit y', { thread: at })
    const waits = await slack.posted((p) => p.thread === at && /waits for you/.test(p.text))
    await press(waits, 'Stop')
    await until(() => /you stopped it/i.test(waits.text))
    expect(inThread(slack, at).some((p) => p.text.includes('from the desk'))).toBe(false)
    expect((await chats(c)).length).toBe(1)

    // hostd starts again: nothing is said twice, and the thread is still that chat
    slack.say('!sleep', { thread: at })
    const cut = await slack.posted((p) => p.thread === at && /Duck works(?! in)/.test(p.text))
    await known(cut) // else it is sent again
    await s.stop()
    const c2 = await client((await start(home)).path)
    await until(() => /stopped with an error/i.test(cut.text)) // the turn that the stop cut short
    expect(shown(cut)).not.toContain('button')
    await until(() => inThread(slack, at).some((p) => /Write here to go on/.test(shown(p))))
    const before = slack.posts.length
    slack.say('are you there', { thread: at })
    await slack.posted((p) => p.text === 'echo: are you there')
    expect((await chats(c2)).length).toBe(1)
    expect(slack.posts.length).toBe(before + 2) // a card and an answer

    // off in the Labs: nobody listens, and what was written meanwhile starts nothing later
    await labs(c2, false)
    slack.say('more', { thread: at })
    slack.say('a new one')
    await Bun.sleep(200)
    await labs(c2, true)
    await until(async () => (await c2.call<{ bots: Bot[] }>('bot.list')).bots[0]?.health === 'live')
    await Bun.sleep(1100) // Slack's clock and ours may differ by a tick
    slack.say('and now')
    await slack.posted((p) => p.text === 'echo: and now')
    expect(slack.posts.length).toBe(before + 4)
    expect((await chats(c2)).length).toBe(1)

    // its bot is removed: the messenger says so
    await c2.call('helper.remove', { id: duck.id })
    slack.say('anyone')
    await slack.posted((p) => /not connected to a bot/.test(p.text))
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

// Else a helper forgets the talk with each message, answers where nobody looks, or takes a word as the answer to what it
// asked elsewhere.
test('a helper called by its name has one talk: it goes on from any place, and begins anew once the human closed it', async () => {
  const { slack, c, press } = await rig(['app', 'site'])
  const helper = (name: string, more = {}) =>
    c.call('helper.put', {
      helper: {
        ...{ id: asHelperId(crypto.randomUUID()), name, prompt: 'You edit.', agent: 'claude', permission: 'bypass' },
        ...more,
      },
    })
  try {
    await helper('Editor')
    const at = slack.say('editor, collect the notes'),
      pick = await slack.posted((p) => p.thread === at && /Editor: in which project/.test(p.text))
    // more words before the pick: the question moves with them, none is lost
    const next = slack.say('Editor, and the bills'),
      moved = await slack.posted((p) => p.thread === next && /Editor: in which project/.test(p.text))
    await until(() => !shown(pick).includes('button'))
    await press(moved, 'site')
    const said = await slack.posted((p) => /echo/.test(p.text))
    expect([said.thread, said.text]).toEqual([next, 'echo: collect the notes\n\nand the bills'])
    await slack.posted((p) => p.thread === next && /Editor: done/.test(p.text))
    const [chat] = await chats(c)
    expect(chat!.helper).toBeDefined()

    // it asks there; a word from another place goes on with the talk and answers nothing
    slack.say('!edit x', { thread: at })
    const go = await slack.posted((p) => p.thread === at && /Go on\?/.test(p.text)),
      two = slack.say('Editor: add the bills')
    await slack.posted((p) => p.thread === two && /Editor waits for your answer/.test(p.text))
    slack.say('yes', { thread: two })
    await until(() => slack.posts.filter((p) => p.thread === two && /waits for your answer/.test(p.text)).length === 2)
    expect(shown(go)).toContain('button')
    await press(go, 'yes')
    await until(() => /Your answer: yes/.test(shown(go)))
    await slack.posted((p) => p.thread === two && /echo: .*yes/s.test(p.text))
    slack.say('and more', { thread: at })
    await slack.posted((p) => p.thread === at && p.text === 'echo: and more')
    expect((await chats(c)).length).toBe(1)
    expect((await c.call<Result<'helper.list'>>('helper.list')).bots).toEqual({ [chat!.id]: 'slack' })

    // closed in duckdock: the next word begins a new one, in the first place too
    await c.call('session.archive', { session: chat!.id })
    slack.say('are you there', { thread: at })
    const anew = await slack.posted((p) => p.thread === at && p !== pick && /in which project/.test(p.text))
    await press(anew, 'app')
    await slack.posted((p) => /A new talk/.test(shown(p)))
    await slack.posted((p) => p.text === 'echo: are you there')

    // spent, or a name that is nobody's
    await helper('Poor', { maxUsd: 0.000001, projects: [] })
    const none = slack.say('Poor, go')
    await slack.posted((p) => p.thread === none && /projects of the bot “Poor” are gone/.test(p.text))
    const task = slack.say('Edit, go')
    await slack.posted((p) => p.thread === task && p.text.startsWith('Duck: in which project'))
    slack.say('Foreman, what waits?', { thread: at }) // in the thread of another too
    await slack.posted((p) => p.thread === at && /factory is off/.test(p.text))
  } finally {
    slack.stop()
  }
})

// Else a bot of 0.15 is gone after the update, comes twice, or may do more than the human let it.
test('a bot that was an automation becomes one of the human’s bots, once, with its words, projects and rights', async () => {
  const { slack, c } = await rig(['app', 'site'], null)
  try {
    const a: Automation = {
      id: asAutomationId(crypto.randomUUID()),
      name: 'From Slack',
      on: true,
      sources: [{ kind: 'bot', bot: 'slack', approve: false }],
      hosts: { kind: 'machines', ids: [asMachineId(crypto.randomUUID())] },
      places: [{ kind: 'repo', origin: 'https://example.com/team/site.git' }],
      action: { kind: 'chat', agent: 'claude', permission: 'bypass', sandbox: true, prompt: 'Be brief.' },
    }
    await c.call('automation.sync', { automations: [a] })
    const helpers = async () => (await c.call<Result<'helper.list'>>('helper.list')).helpers,
      [made] = await helpers(),
      site = (await c.call<Project[]>('project.list')).find((p) => p.name === 'site')!
    expect(made).toMatchObject({ name: 'From Slack', prompt: 'Be brief.', projects: [site.id], permission: 'ask' })
    expect((await c.call<{ bots: Bot[] }>('bot.list')).bots).toMatchObject([
      { kind: 'slack', helper: made!.id, approve: false, foreman: false },
    ])
    expect((await c.call<Result<'automation.runs'>>('automation.runs')).automations).toEqual([])
    await expect(c.call('automation.run', { id: a.id })).rejects.toThrow(/is a bot now/)
    slack.say('hello')
    const chat = await until(async () => (await chats(c))[0])
    expect(chat.helper).toBe(made!.id)
    await c.call('helper.remove', { id: made!.id })
    await c.call('automation.sync', { automations: [{ ...a, name: 'Again' }] })
    expect(await helpers()).toEqual([])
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

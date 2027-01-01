// Dispatch checks params once (schema/params/params.ts): a malformed call is refused naming its path before the handler runs.
// Each agent method's handler resolves its token first, so a field's error under a bogus token proves it never ran.
import { afterEach, expect, test } from 'bun:test'

import { AGENT_METHODS, type Method, ONCE } from '../../protocol.ts'
import { PARAMS } from '../../schema/params/params.ts'
import { cleanup, client, start, temp } from '../hostd-harness.ts'

afterEach(cleanup)

const token = 'bogus'
const bad: Partial<Record<Method, [object, string]>> = {
  'board.post': [{ token, text: ' ' }, 'text must be 1 to 16384 characters'],
  'board.read': [{ token, since: -1 }, 'since must be a non-negative integer'],
  'channel.create': [{ token, name: 'a b', purpose: '', members: [] }, 'name must be letters, digits and -'],
  'channel.invite': [{ token, channel: 'hub', who: '' }, 'who must be 1 to 60 characters'],
  'channel.leave': [{ token, channel: '' }, 'channel must be 1 to 40 characters'],
  'session.start': [
    { token, ticket: 'ENG-1', agent: 'nope', prompt: 'p' },
    'agent must be one of claude, codex, opencode, antigravity',
  ],
  'session.tell': [{ token, session: 's', prompt: ' ' }, 'prompt must be'],
  'session.close': [{ token, session: 1 }, 'session must be a string'],
  'session.read': [{ token, session: 1 }, 'session must be a string'],
  'session.wait': [{ token, session: 's', timeoutSec: 601 }, 'timeoutSec must be an integer of 1 to 600'],
  'session.denied': [{ token, id: 'x', tool: 1 }, 'tool must be a string'],
  'session.subagent': [{ token, tool: 'Agent', check: 'model', model: 1 }, 'model must be a string'],
  'session.review': [{ token, rid: '' }, 'rid must be 1 to 100 characters'],
  'artifact.publish': [{ token, path: 'a.md', url: 'https://' }, 'url must be an https URL of up to 2000 characters'],
  'url.ask': [{ token, url: 'javascript:alert(1)' }, 'url must be an http(s) URL of up to 2000 characters'],
  'artifact.threads_of': [{ token, path: 1 }, 'path must be a string'],
  'artifact.reply': [{ token, thread: '' }, 'thread must be 1 to 64 characters'],
  'kit.agent_read': [{ token, name: '../x' }, 'name must be lower case letters'],
  'kit.agent_save': [{ token, name: 'a', folder: 'a', base: 'x' }, 'base must be a sha256 in hex'],
  'notes.agent_save': [{ token, kind: 'order', text: 'x' }, 'kind must be decision, fact, view or plan'],
  'notes.agent_forget': [{ token, id: 0 }, "id must be a note's number"],
  'notes.agent_find': [{ token, query: '' }, 'query must be 1 to 200 characters'],
  'helper.agent_ask': [{ token, name: '' }, 'name must be 1 to 100 characters'],
  'helper.agent_say': [{ token, chat: 's', text: '' }, 'text must be 1 to 4000 characters'],
  'helper.agent_retry': [{ token, where: 'p', key: '' }, 'key must be 1 to 100 characters'],
  'helper.agent_watch': [{ token, after: 1, text: 'x' }, 'after must be 5 to 10080 minutes'],
  'helper.agent_answer': [
    { token, chat: 's', id: 'q', answers: [['a']], why: 'w', sure: 0.9, undo: 'no', human: false },
    'undo must be easy or hard',
  ],
  'helper.agent_build': [
    { token, where: 'x', title: 't', prompt: 'p', criteria: ['c'], size: 'huge' },
    'size must be one of small, usual, big',
  ],
  'helper.agent_task': [{ token, where: '' }, 'where must be 1 to 200 characters'],
  'automation.agent_draft': [{ token, name: 'a', cron: '* * * * *', where: 'x' }, 'where must be project or own'],
  'factory.submit': [{ token, key: '../x' }, 'key must be a ticket key, like ENG-123'],
  'mcp.agent_put': [
    { token, name: 'DuckDock-tools', command: 'x' },
    'name must be letters, digits, _ and - (up to 40), not starting with duckdock',
  ],
  'tracker.call': [{ token, op: 'get', args: 1 }, 'args must be a table'],
  'mcp.relay': [
    { token, server: 'duckdock', method: 'tools/list' },
    'server must be letters, digits, _ and - (up to 40), not starting with duckdock',
  ],
  'factory.verdict': [{ token, criteria: [{ id: 'c1', pass: 'yes' }] }, 'criteria[0].pass must be true or false'],
  'heavy.start': [{ token, name: 'bun', args: [], cwd: 'x', env: {} }, 'cwd must be an absolute path'],
  'heavy.end': [{ token, id: 'x', code: 'x', ms: 1 }, 'code must be '],
  'box.run': [{ token, command: '' }, 'command must be 1 to 100000 characters'],
  'git.run': [{ token, command: '' }, 'command must be 1 to 100000 characters'],
  'factory.propose': [{ token, title: 'a\nb', prompt: 'p' }, 'title must be one line of 1 to 200 characters'],
  'factory.result': [{ token, text: '' }, 'text must be 1 to 100000 characters'],
  'factory.already': [{ token, ref: '', evidence: 'x' }, 'ref must be 1 to'],
  'factory.blocked': [{ token, why: '' }, 'why must be 1 to 300 characters'],
  'factory.ask': [
    { token, question: 'q', options: [{ label: '' }] },
    'options must be up to 6, each a label of 1 to 80 characters',
  ],
  'factory.dispute_open': [{ token, criterion: 'c1', why: '' }, 'why must be 1 to 4000 characters'],
  'screen.look': [{ token, ref: '#a' }, "ref must be an element's ref from screen_look, like e12"],
  'screen.logs': [{ token, errors: 1 }, 'errors must be true or false'],
  'screen.open': [{ token, description: 'd', url: 'file:///etc/passwd' }, 'url must be an http or https address'],
  'screen.act': [{ token, description: 'd', do: 'eval' }, 'do must be one of click, type, key, scroll'],
  'term.agent_open': [{ token }, 'description must be'],
  'term.box': [{ token, cols: 0.5, rows: 24 }, 'cols must be a non-negative integer'],
  // tmux types a name that it does not know as text
  'term.agent_send': [{ token, description: 'd', terminal: '1-1', keys: ['Return'] }, 'keys[0] must be one of'],
  'term.agent_read': [{ token, terminal: '1-1', lines: 0 }, 'lines must be a whole number'],
  'term.agent_wait': [{ token, terminal: '1-1', seconds: 60 }, 'seconds must be a number from 1 to 50'],
}

test('every agent method refuses malformed params by path, before its handler; an extra key passes', async () => {
  const c = await client((await start(await temp())).path)
  const alone = [
    'session.peers',
    'session.options',
    'session.review_read',
    'session.wake',
    'kit.agent_list',
    'mcp.agent_list',
    'helper.agent_look',
    'term.agent_list',
  ]
  for (const m of AGENT_METHODS) {
    await expect(c.call(m, { token: 5 })).rejects.toThrow(/^token must be a string$/)
    if (alone.includes(m)) continue // a token alone
    const [params, message] = bad[m] ?? [{}, `no case for ${m}`]
    await expect(c.call(m, params)).rejects.toThrow(message)
  }
  expect(await c.call('project.list', { extra: 1 })).toEqual([])
})

// An oversized field would reach a notification over hostd's output cap and be dropped unsent: a tools/call then
// ended unknown after its timeout and sank its client in the queue. The schema refuses it at once, by its path.
test('input that would overflow a notification is refused before its handler', async () => {
  const c = await client((await start(await temp())).path)
  const big = 'x'.repeat(5 << 20)
  await expect(
    c.call('mcp.relay', { token, server: 's', method: 'tools/call', params: { arguments: { big } } }),
  ).rejects.toThrow(/^params must be JSON of up to 4 MB$/)
  await expect(c.call('board.post', { token, text: big })).rejects.toThrow(/^text must be 1 to 16384 characters$/)
  await expect(c.call('tracker.call', { token, op: 'comment', args: { text: big } })).rejects.toThrow(
    /^args\.text must be 1 to 30000 characters$/,
  )
})

// once.ts keys a retry on rid: a ONCE method whose params drop it runs again on each resend.
test('every ONCE method takes a rid', () => {
  expect(
    ONCE.filter((m) => {
      const s = PARAMS[m]
      return !('shape' in s && 'rid' in s.shape)
    }),
  ).toEqual([])
})

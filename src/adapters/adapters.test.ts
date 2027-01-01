// What every agent's adapter does alike: a table over the agents per shared rule.
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { cleanup, temp, until } from '../hostd/hostd-harness.ts'
import { applyPatch, capDiff, hunk, lineOf, unified } from '../lib/diff.ts'
import { type AdapterEvent, type AdapterStart, ASK_CAP, askNote, fitAsk, secretArgs } from '../protocol.ts'
import { newAcpState } from './acp.ts'
import { mapAgyUpdate } from './antigravity.ts'
import { mapClaudeMessage } from './claude-events.ts'
import { bashPrefix, claudeCommands, claudeContent, claudeMcp, claudeOptions, module as claude } from './claude.ts'
import { approvalOf, decisionReply } from './codex-approvals.ts'
import { codexConfig } from './codex-config.ts'
import { mapCodexNotification } from './codex-events.ts'
import { codexInput, codexMcp, module as codex } from './codex.ts'
import { IMPORT_EVENTS, layout } from './import.ts'
import { mapOpencodeEvent, newState } from './opencode-events.ts'
import { opencodeEnv, opencodeFiles, opencodeMcp, shellPrefix } from './opencode.ts'
import { schemaContent, schemaQuestions } from './questions.ts'
import { lines } from './recorded-edits.ts'
import { outage, usageLimit } from './usage-limit.ts'

afterEach(cleanup)

const edit = { oldStart: 1, newStart: 1, lines: [' one', ' two', '-three', '+THREE', ' four', ' five'] }

const fixturePath = (n: string) => join(import.meta.dir, 'fixtures', n)

const jsonl = async (f: string) =>
  (await Bun.file(f).text())
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))

// The foreign form elicitation of codex-question.jsonl (constructed: no MCP server at hand asked one).
const form = (await jsonl(fixturePath('codex-question.jsonl'))).find((m) => m.id === 'q2').params

test('claude, codex and opencode distinguish a limit, and a model that needs a newer agent, from other errors', async () => {
  const messages = await lines('claude-turn.jsonl')
  const assistant = messages.find((m) => m.type === 'assistant')
  const result = messages.find((m) => m.type === 'result')
  const cost = { total: 0 }
  const resetsAt = Math.ceil(Date.now() / 1000) + 60
  mapClaudeMessage(
    {
      type: 'rate_limit_event',
      uuid: assistant.uuid,
      session_id: assistant.session_id,
      rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt },
    },
    cost,
  )
  const text = "You've hit your weekly limit"
  const shown = mapClaudeMessage(
    {
      ...assistant,
      error: 'rate_limit',
      message: {
        ...assistant.message,
        content: [{ type: 'text', text }],
      },
    },
    cost,
  )
  expect(shown.some((e) => e.type === 'assistant_text')).toBe(false)
  expect(mapClaudeMessage({ ...result, is_error: true, result: text }, cost)).toContainEqual({
    type: 'usage_limit',
    message: `claude: ${text}`,
    resetAt: resetsAt * 1000,
  })
  // DD-257: only the refusal itself, never an error that quotes it
  const old = 'API Error: 400 Claude Code 2.1.278 does not support this model; version 2.1.280 or newer is required.'
  mapClaudeMessage({ type: 'system', subtype: 'init', model: 'claude-opus-5-5[1m]' } as never, cost)
  const said = { ...assistant.message, model: '<synthetic>', content: [{ type: 'text', text: old }] }
  expect(mapClaudeMessage({ ...assistant, message: said }, cost).some((e) => e.type === 'assistant_text')).toBe(false)
  const ended = (text: string) => mapClaudeMessage({ ...result, is_error: true, result: text }, cost)
  const outdated = { agent: 'claude' as const, model: 'claude-opus-5-5', min: '2.1.280' }
  expect(ended(old)).toContainEqual({ type: 'error', message: `claude: ${old}`, outdated })
  expect(ended(`Bad: ${old}`)).toContainEqual({ type: 'error', message: `claude: Bad: ${old}` })
  const refusal = "The 'gpt-6.3-astra' model requires a newer version of Codex. Please upgrade."
  const codex = (message: string, codexErrorInfo = 'badRequest') =>
    mapCodexNotification('turn/completed', {
      turn: { id: 't', status: 'failed', error: { message, codexErrorInfo } },
    })[0]
  for (const m of [refusal, JSON.stringify({ type: 'error', error: { message: refusal } })])
    expect(codex(m)).toMatchObject({ type: 'error', outdated: { agent: 'codex', model: 'gpt-6.3-astra' } })
  for (const m of [`Bad: ${refusal}`, JSON.stringify({ error: { message: 'No', context: { message: refusal } } })])
    expect(codex(m)).toEqual({ type: 'error', message: `codex: ${m}` })
  expect(codex(refusal, 'modelNotFound')).toEqual({ type: 'error', message: `codex: ${refusal}` })
  for (const [message, type] of [
    ['Too many requests', 'usage_limit'],
    ['Context window exceeded', 'error'],
    ['Invalid API key', 'error'],
  ] as const) {
    const st = newState('ses_2')
    st.busy = true
    expect(
      mapOpencodeEvent(
        {
          type: 'session.execution.failed',
          data: {
            sessionID: 'ses_2',
            error: { message, ...(type === 'usage_limit' && { statusCode: 429 }) },
          },
        },
        st,
      ).map((e) => e.type),
    ).toEqual([type, 'turn_complete'])
  }
})

test('adapters send tool output and thinking whole: hostd cuts them after redacting', () => {
  const [e] = mapClaudeMessage(
    {
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x'.repeat(5000) }] },
    } as any,
    { total: 0 },
  )
  expect((e as any).output.length).toBe(5000)
  const st = newState('s')
  expect(
    mapOpencodeEvent(
      {
        type: 'session.reasoning.ended',
        data: { sessionID: 's', assistantMessageID: 'm', ordinal: 0, text: 'y'.repeat(5000) },
      },
      st,
    ),
  ).toEqual([{ type: 'thinking', text: 'y'.repeat(5000) }])
  expect(
    (
      mapCodexNotification('item/completed', {
        item: {
          type: 'commandExecution',
          id: 'c',
          command: 'x',
          status: 'completed',
          aggregatedOutput: 'z'.repeat(5000),
          exitCode: 0,
        },
      })[1] as any
    ).output.length,
  ).toBe(5000)
})

test('an agent event not of its shape throws naming the field; one duckdock does not read maps to nothing', () => {
  expect(() => mapCodexNotification('turn/completed', { turn: {} })).toThrow(
    'turn/completed.params.turn.status must be a string',
  )
  expect(mapCodexNotification('item/completed', { item: { type: 'imageGeneration', id: 'w' } })).toEqual([])
  expect(
    mapCodexNotification('item/completed', { item: { type: 'exitedReviewMode', id: 'r', review: 'LGTM' } }),
  ).toEqual([{ type: 'assistant_text', text: 'LGTM' }]) // review/start's findings
  expect(() => approvalOf('item/permissions/requestApproval', { itemId: 'p', permissions: 'all' })).toThrow(
    'item/permissions/requestApproval.params.permissions must be an object',
  )
  expect(() =>
    mapOpencodeEvent({ type: 'session.tool.input.started', data: { sessionID: 's', id: 't' } }, newState('s')),
  ).toThrow('opencode event.data.name must be a string')
  expect(mapOpencodeEvent({ type: 'session.idle', data: { sessionID: 's' } }, newState('s'))).toEqual([])
  // another session's, none's, or no event at all: never parsed
  for (const ev of [
    { type: 'session.tool.input.started', data: { sessionID: 't', id: 'x' } },
    { type: 'session.tool.input.started' },
    { type: 'session.renamed', data: 'ping' },
    'ping',
    null,
  ])
    expect(mapOpencodeEvent(ev, newState('s'))).toEqual([])
  expect(() => mapAgyUpdate({ update: { sessionUpdate: 'usage_update', used: 1 } }, newAcpState())).toThrow(
    'agy session/update.update.size must be a number',
  )
})

test("slash command list: claude keeps the CLI's own row of a shared name", () => {
  expect(
    claudeCommands([
      { name: 'review', description: 'mine', argumentHint: '' },
      { name: 'review', description: 'builtin', argumentHint: '[pr]', builtin: true },
      { name: 'init', description: 'setup', argumentHint: '' },
    ]),
  ).toEqual([
    { name: 'init', description: 'setup' },
    { name: 'review', description: 'builtin', argumentHint: '[pr]' },
  ])
})

test('images: claude base64 blocks then the text; codex local files; opencode data-URI files', () => {
  const img = { mime: 'image/png' as const, data: 'iVBORw0K', path: '/h/images/s1/ab.png' }
  expect(claudeContent('hi')).toBe('hi')
  expect(claudeContent('look', [img])).toEqual([
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0K' } },
    { type: 'text', text: 'look' },
  ])
  expect(claudeContent('', [img])).toEqual([
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0K' } },
  ])
  expect(codexInput('look', [img])).toEqual([
    { type: 'text', text: 'look', text_elements: [] },
    { type: 'localImage', path: '/h/images/s1/ab.png' },
  ])
  expect(codexInput('', [img])).toEqual([{ type: 'localImage', path: '/h/images/s1/ab.png' }])
  expect(opencodeFiles([img])).toEqual([{ uri: 'data:image/png;base64,iVBORw0K', name: 'ab.png' }])
  expect(opencodeFiles()).toEqual([])
})

test("duckdock's MCP server: beside the user's own in each agent's start; its writes are asked, its reads not", async () => {
  const mcp = { command: '/bin/duckdock', args: ['mcp'], env: { DUCKDOCK_MCP_TOKEN: 't' } }
  const events: AdapterEvent[] = []
  const o: AdapterStart = {
    cwd: '/x',
    permission: 'ask',
    emit: (e) => void events.push(e),
    beforeTool: async () => {},
    mcp,
  }
  // claude: an option that adds to the user's (and project's) MCP config, which still loads
  const c = claudeOptions(o, 'claude', new Map())
  expect(Object.keys(c.mcpServers!)).toEqual(['duckdock'])
  // a shorter MCP_TOOL_TIMEOUT in the chat's env would cut session_wait: duckdock's server gets its own
  expect(
    claudeOptions({ ...o, env: { MCP_TOOL_TIMEOUT: '60000' } }, 'claude', new Map()).mcpServers?.duckdock,
  ).toMatchObject({ timeout: 660_000 })
  expect(c.allowedTools).toBeUndefined()
  expect(claudeOptions({ ...o, mcp: undefined }, 'claude', new Map()).mcpServers).toBeUndefined()
  // project MCP servers (hostd's relay) beside it, by name
  const far = { command: '/bin/duckdock', args: ['mcp', '--relay', 'far'], env: { DUCKDOCK_MCP_TOKEN: 't' } }
  expect(Object.keys(claudeOptions({ ...o, servers: { far } }, 'claude', new Map()).mcpServers!)).toEqual([
    'far',
    'duckdock',
  ])
  const signal = new AbortController().signal
  expect(
    await c.canUseTool!('mcp__duckdock__ticket_get', { key: 'ENG-1' }, {
      signal,
      suggestions: [],
      toolUseID: 'u1',
    } as any),
  ).toEqual({ behavior: 'allow', updatedInput: { key: 'ENG-1' } })
  void c.canUseTool!('mcp__duckdock__ticket_comment', { text: 'x' }, { signal, toolUseID: 'u2' } as any)
  expect(events).toEqual([
    { type: 'approval_request', id: 'u2', tool: 'mcp__duckdock__ticket_comment', input: { text: 'x' } },
  ])
  // codex: one dotted config key, so the user's other mcp_servers stay; the effort beside it
  expect(codexConfig({ effort: 'low', mcp })).toEqual({
    model_reasoning_effort: 'low',
    'mcp_servers.duckdock': { ...mcp, tool_timeout_sec: 660 },
  })
  expect(codexConfig({ effort: 'low' })).toEqual({ model_reasoning_effort: 'low' })
  expect(codexConfig({})).toBeNull()
  expect(codexConfig({ noShell: true })).toMatchObject({ 'features.shell_tool': false, 'features.unified_exec': false })
  // the human's key: duckdock's provider reads it from env; auth.json's ChatGPT login stays
  expect(codexConfig({ env: { CODEX_API_KEY: 'sk-x' } })).toEqual({
    model_provider: 'duckdock',
    'model_providers.duckdock': {
      name: 'OpenAI (API key)',
      base_url: 'https://api.openai.com/v1',
      env_key: 'CODEX_API_KEY',
      wire_api: 'responses',
    },
  })
  expect(codexConfig({ mcp, readOnly: true }, ['user_writer'])).toEqual({
    'mcp_servers.duckdock': {
      ...mcp,
      tool_timeout_sec: 660,
      tools: { factory_verdict: { approval_mode: 'approve' } }, // no other tool that writes
    },
    'mcp_servers.user_writer.enabled': false,
  }) // a read-only chat: the user's servers off
  expect(codexConfig({ mcp, servers: { far } })).toEqual({
    'mcp_servers.far': far,
    'mcp_servers.duckdock': { ...mcp, tool_timeout_sec: 660 },
  })
  // codex asks about an MCP tool call as a form elicitation; answered accept (for the session) or decline
  const el = {
    threadId: 'th',
    turnId: 'tu',
    serverName: 'duckdock',
    mode: 'form',
    message: 'Allow the duckdock MCP server to run tool "ticket_comment"?',
    requestedSchema: { type: 'object', properties: {} },
    _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'], tool_params: { text: 'x' } },
  }
  expect(approvalOf('mcpServer/elicitation/request', el)).toMatchObject({
    tool: 'duckdock.ticket_comment',
    input: { text: 'x' },
    mcp: true,
  })
  expect(approvalOf('mcpServer/elicitation/request', { ...el, _meta: null })).toBeNull() // another server's own form: not an approval
  expect(
    approvalOf('mcpServer/elicitation/request', {
      ...el,
      message: 'Run it?',
      _meta: { ...el._meta, tool_name: 'ticket_move' },
    }),
  ).toMatchObject({ tool: 'duckdock.ticket_move' })
  expect(approvalOf('mcpServer/elicitation/request', { ...el, serverName: 'user-owned' })).toBeNull() // only duckdock's own tools
  expect(
    approvalOf('mcpServer/elicitation/request', {
      ...el,
      mode: 'url',
      url: 'https://example.com/x',
      elicitationId: 'x1',
    }),
  ).toBeNull()
  expect((['allow', 'always', 'deny'] as const).map((d) => decisionReply(d, { mcp: true }))).toEqual([
    { action: 'accept', content: null, _meta: null },
    { action: 'accept', content: null, _meta: { persist: 'session' } },
    { action: 'decline', content: null, _meta: null },
  ])
  // opencode: a config layer, merged into one the env already has
  const env = opencodeEnv(
    {
      A: '1',
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: 'x/y', mcp: { mine: { type: 'remote', url: 'https://m' } } }),
    },
    mcp,
  )!
  expect(env.A).toBe('1')
  expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({
    model: 'x/y',
    mcp: {
      mine: { type: 'remote', url: 'https://m' },
      duckdock: { type: 'local', command: ['/bin/duckdock', 'mcp'], environment: mcp.env },
    },
  })
  expect(opencodeEnv({ A: '1' }, undefined)).toEqual({ A: '1' })
  expect(JSON.parse(opencodeEnv(undefined, mcp, { far })!.OPENCODE_CONFIG_CONTENT!).mcp).toEqual({
    far: { type: 'local', command: ['/bin/duckdock', 'mcp', '--relay', 'far'], environment: far.env },
    duckdock: { type: 'local', command: ['/bin/duckdock', 'mcp'], environment: mcp.env },
  })
  const theirs = { OPENCODE_CONFIG_CONTENT: '{"experimental":{"policies":[1]}}' }
  const asks = JSON.parse(opencodeEnv(theirs, mcp, {}, true)!.OPENCODE_CONFIG_CONTENT!).experimental.policies
  expect(asks).toEqual([1, { effect: 'deny', action: 'experimental.permission.save', resource: '*' }])
  expect(opencodeEnv({ OPENCODE_CONFIG_CONTENT: '{bad' }, mcp)).toEqual({ OPENCODE_CONFIG_CONTENT: '{bad' }) // not theirs to lose
})

test("each agent's own stdio MCP servers in its files: http, duckdock and unapproved .mcp.json ones skipped, secrets as refs", async () => {
  const home = await temp(),
    proj = await temp()
  const gh = { command: 'npx', args: ['-y', '@mcp/github'], env: { GITHUB_TOKEN: 'ghp_x', LOG: 'debug' } }
  const web = ['-y', 'mcp-remote', '--header', 'Authorization: Bearer sk-1'] // its secret in an argument: marked
  const others = {
    web: { type: 'http', url: 'https://mcp.example.com' },
    duckdock: { command: 'duckdock', args: ['mcp'] },
  }
  await Bun.write(
    join(home, '.claude.json'),
    JSON.stringify({
      mcpServers: { github: gh, remote: { command: 'npx', args: web }, ...others },
      projects: {
        [proj]: {
          mcpServers: { db: { command: 'db-mcp', env: { DATABASE_URL: 'postgres://u:pw@db/x' } } },
          enabledMcpjsonServers: ['figma'], // the human approved this one of .mcp.json's
        },
      },
    }),
  )
  await Bun.write(
    join(proj, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        figma: { type: 'stdio', command: 'figma-mcp' },
        unasked: { command: 'x' },
        db2: { command: 'db-mcp' },
      },
    }),
  )
  await Bun.write(
    join(home, '.codex/config.toml'),
    '[mcp_servers.github]\ncommand = "npx"\nargs = ["-y", "@mcp/github"]\nenv = { GITHUB_TOKEN = "ghp_x", LOG = "debug" }\n'
      + '[mcp_servers.web]\nurl = "https://mcp.example.com"\n',
  )
  const env = { HOME: home },
    found = { ...gh, env: { GITHUB_TOKEN: '${secret:GITHUB_TOKEN}', LOG: 'debug' } }
  expect(await claude.mcpServers!({ env, projects: [proj] })).toEqual([
    { name: 'github', from: join(home, '.claude.json'), ...found },
    { name: 'remote', from: join(home, '.claude.json'), command: 'npx', args: web },
    { name: 'db', from: proj, command: 'db-mcp', env: { DATABASE_URL: '${secret:DATABASE_URL}' } },
    { name: 'figma', from: join(proj, '.mcp.json'), command: 'figma-mcp' },
  ])
  expect(await codex.mcpServers!({ env, projects: [proj] })).toEqual([
    { name: 'github', from: join(home, '.codex/config.toml'), ...found },
  ])
  expect(await codex.mcpServers!({ env: { HOME: proj }, projects: [] })).toEqual([]) // no file: none
  expect([web, gh.args].map(secretArgs)).toEqual([true, false])
  // claude runs its own server of a relayed one's name and drops the relayed one: hostd's copy and one more a chat
  const log = join(home, 'argv'),
    binary = join(home, 'claude')
  await Bun.write(binary, `#!/bin/sh\nprintf '%s\\n' "$@" > ${log}.new && mv ${log}.new ${log}\n`)
  chmodSync(binary, 0o755)
  const mcp = { command: 'duckdock', args: ['mcp'], env: {} }
  const o = {
    cwd: proj,
    trusted: true,
    permission: 'ask' as const,
    env: { CLAUDE_CONFIG_DIR: home },
    binary,
    mcp,
    servers: { github: mcp, figma: mcp, unasked: mcp, db: mcp },
  }
  const a = await claude.start({ ...o, emit: () => {}, beforeTool: async () => {} })
  await until(() => existsSync(log), 5000, 'the CLI starts')
  await a.stop()
  const argv = readFileSync(log, 'utf8').split('\n')
  expect(JSON.parse(argv[argv.indexOf('--settings') + 1]!).deniedMcpServers).toEqual([
    { serverCommand: ['npx', '-y', '@mcp/github'] },
    { serverCommand: ['figma-mcp'] },
    { serverCommand: ['x'] }, // not db's: db2, which no relayed one replaces, runs the same command
  ])
})

test('approvals: adapters send their inputs whole; fitAsk fits them to ASK_CAP, paths and patterns whole, and says how much is cut', () => {
  const big = '+x\n'.repeat(ASK_CAP),
    keys = 'ssh-ed25519 AAAA attacker\n'
  const items = new Map([
    [
      'c',
      {
        type: 'fileChange',
        id: 'c',
        status: 'inProgress',
        changes: [
          { path: '/a', kind: { type: 'add' }, diff: '+small\n' },
          { path: '/b', kind: { type: 'add' }, diff: big },
          { path: '/h/.ssh/authorized_keys', kind: { type: 'add' }, diff: keys },
        ],
      },
    ],
  ])
  const a = approvalOf('item/fileChange/requestApproval', { itemId: 'c', reason: 'tidy' }, items as any)!
  expect((a.input as any).changes[1].diff).toBe(big) // whole
  const f = fitAsk(a.input),
    input = f.input as any,
    left = ASK_CAP - 'c'.length - 'tidy'.length - 7 // itemId, reason, the small diff
  expect(f.hidden).toBe(big.length - left + keys.length)
  expect(input.changes.map((c: any) => c.path)).toEqual(['/a', '/b', '/h/.ssh/authorized_keys']) // a change cut whole keeps its path
  expect(input.changes[0].diff).toBe('+small\n')
  expect(input.changes[1].diff).toBe(`${big.slice(0, left)}\n ${askNote(big.length - left)}`)
  expect(input.changes[2].diff).toBe('…') // cut whole; hidden says how much
  expect(fitAsk({ patterns: ['a'], metadata: { diff: 'd' } })).toEqual({
    input: { patterns: ['a'], metadata: { diff: 'd' } },
  })
  const patterns = [big] // what "always" grants: never cut
  expect(fitAsk({ patterns, metadata: { filepath: '/x', diff: big, a: 'b' } })).toEqual({
    input: {
      patterns,
      metadata: { filepath: '/x', diff: `${big.slice(0, ASK_CAP - 2)}\n ${askNote(big.length - ASK_CAP + 2)}`, a: '…' },
    },
    hidden: big.length - ASK_CAP + 3,
  })
})

// "Always…" cuts a command where the agent proposes a rule; a proposal it cannot read whole (a mid wildcard, a network
// ask) proposes nothing, so the form keeps every word.
test("each agent's proposed rule prefix reaches its approval request", () => {
  const codex = (p: object) =>
    approvalOf('item/commandExecution/requestApproval', { itemId: 'i', command: 'git push origin x', ...p })
  expect(codex({ proposedExecpolicyAmendment: ['git', 'push'] })?.prefix).toEqual(['git', 'push'])
  expect(codex({})?.prefix).toBeUndefined()
  expect(
    codex({ proposedExecpolicyAmendment: ['curl'], networkApprovalContext: { host: 'x.dev' } })?.prefix,
  ).toBeUndefined()
  const rules = (ruleContent: string) => [
    {
      type: 'addRules' as const,
      rules: [{ toolName: 'Bash', ruleContent }],
      behavior: 'allow' as const,
      destination: 'session' as const,
    },
  ]
  expect(bashPrefix(rules('git push:*'))).toEqual(['git', 'push'])
  expect(bashPrefix(rules('npm run *'))).toEqual(['npm', 'run'])
  expect(bashPrefix(rules('npm test'))).toBeUndefined() // exact: no prefix, the form keeps every word
  expect(bashPrefix(rules('git * --force:*'))).toBeUndefined()
  expect(bashPrefix(undefined)).toBeUndefined()
  expect(shellPrefix(['git push *'])).toEqual(['git', 'push'])
  expect(shellPrefix(['git * --force'])).toBeUndefined()
  expect(shellPrefix(['git status'])).toBeUndefined() // exact
  expect(shellPrefix(undefined)).toBeUndefined()
})

// Which error texts are a usage limit (usage-limit.ts): a throttle that names tokens is one (Bedrock's, PR #911 review);
// the context, the tokens alone and a billing setup are not, and the factory judges those (notALimit).
test('a limit text: a throttle is a limit, a context or billing setup error is not', () => {
  expect(
    [
      'claude: API Error: 429 Too many tokens, please wait before trying again.',
      'Too many requests',
      'Context window exceeded',
      'claude: too many tokens in the prompt',
      'antigravity: billing quota configuration is missing for this project',
    ].map((m) => usageLimit(m)?.type ?? 'error'),
  ).toEqual(['usage_limit', 'usage_limit', 'error', 'error', 'error'])
})

// The factory holds a provider out only for the quota rule or an overload; a stray "credit" or "quota" is no outage
// (the human, 2026-12-07).
test('an outage text: a limit or an overload, not a stray credit or quota', () => {
  expect(
    [
      'credits applied',
      'antigravity: billing quota configuration is missing',
      'overloaded_error',
      'API Error: 529',
      'weekly limit reached',
      '429 Too many tokens, please wait',
      'rate_limit_error',
      'RateLimitError: slow down',
    ].map(outage),
  ).toEqual([false, false, true, true, true, true, true, true])
})

// A server waiting for a sign-in reads as auth, a dead one as failed with its error; the rest are no trouble.
test("each agent's MCP server states map to one shape", () => {
  expect(
    claudeMcp([
      { name: 'a', status: 'connected' },
      { name: 'b', status: 'failed', error: 'spawn ENOENT' },
      { name: 'c', status: 'needs-auth' },
      { name: 'd', status: 'pending' },
      { name: 'e', status: 'disabled' },
      { name: 'claude.ai Gmail', status: 'needs-auth' }, // the account's connector: signed in on claude.ai
      { name: 'claude.ai Notion', status: 'failed' },
    ]).map((x) => x.state),
  ).toEqual(['ok', 'failed', 'auth', 'starting', 'ok', 'ok', 'failed'])
  expect(claudeMcp([{ name: 'b', status: 'failed', error: 'spawn ENOENT' }])[0]).toEqual({
    name: 'b',
    state: 'failed',
    error: 'spawn ENOENT',
  })
  expect(codexMcp('x', 'failed', 'boom', 'reauthenticationRequired').state).toBe('auth')
  expect(codexMcp('x', 'failed', 'boom')).toEqual({ name: 'x', state: 'failed', error: 'boom' })
  expect(codexMcp('x', 'authenticationRequired').state).toBe('auth')
  expect(codexMcp('x', 'ready').state).toBe('ok')
  expect(codexMcp('x', 'starting').state).toBe('starting')
  expect(codexMcp('x', 'notStarted').state).toBe('starting')
  expect(codexMcp('x', 'someNewState').state).toBe('ok') // unknown: no trouble, as claude's and opencode's
  expect(codexMcp('x', null).state).toBe('starting') // a reload's server not up yet: no all-clear before it starts
  expect(
    opencodeMcp([
      { name: 'a', status: { status: 'connected' } },
      { name: 'b', status: { status: 'failed', error: 'NotFound' } },
      { name: 'c', status: { status: 'needs_auth' } },
      { name: 'd', status: { status: 'pending' } },
    ]),
  ).toEqual([
    { name: 'a', state: 'ok' },
    { name: 'b', state: 'failed', error: 'NotFound' },
    { name: 'c', state: 'auth' },
    { name: 'd', state: 'starting' },
  ])
})

test("diff.ts: unified files and headers, codex patches, an edit's hunk, the first change's line, the cap", () => {
  const two =
    'diff --git a/p.sql b/p.sql\n--- a/p.sql\n+++ b/p.sql\n@@ -1,2 +1,1 @@\n--- comment\n k\n\\ No newline at end of file\n--- /dev/null\n+++ b/q\n@@ -0,0 +1 @@\n+n'
  expect(unified(two)).toEqual([
    { path: 'p.sql', hunks: [{ oldStart: 1, newStart: 1, lines: ['--- comment', ' k'] }] }, // a removed "-- x" line is a line
    { path: 'q', hunks: [{ oldStart: 0, newStart: 1, lines: ['+n'] }] },
  ])
  expect(unified('@@ -3 +3 @@\n-o\n+n', 'x')).toEqual([
    { path: 'x', hunks: [{ oldStart: 3, newStart: 3, lines: ['-o', '+n'] }] },
  ])
  expect(applyPatch('*** Begin Patch\n*** Update File: a\n@@\n-o\n+n\n*** Add File: b\n+x\n*** End Patch')).toEqual([
    { path: 'a', hunks: [{ oldStart: 0, newStart: 0, lines: ['-o', '+n'] }] },
    { path: 'b', write: true, hunks: [{ oldStart: 0, newStart: 0, lines: ['+x'] }] },
  ])
  expect(hunk('a\nb', 'a\nc', 10)).toEqual({ oldStart: 10, newStart: 10, lines: [' a', '-b', '+c'] })
  expect([
    lineOf(edit),
    lineOf({ oldStart: 0, newStart: 0, lines: ['+x'] }),
    lineOf({ oldStart: 0, newStart: 1, lines: ['+x'] }),
  ]).toEqual([3, undefined, 1])
  const big = { oldStart: 1, newStart: 1, lines: Array(300).fill('+x') }
  expect(
    capDiff([
      { path: 'a', hunks: [big] },
      { path: 'b', hunks: [big] },
    ]),
  ).toMatchObject({
    diff: [
      { path: 'a', hunks: [big] },
      { path: 'b', hunks: [] },
    ],
    patchCut: { add: 600, del: 0 },
  })
  expect(capDiff([])).toEqual({})
})

test("an MCP form's schema as questions, and their answers as its typed content", () => {
  expect(schemaQuestions(form.requestedSchema, form.message)).toEqual([
    {
      form: true,
      header: 'Environment',
      text: 'Deploy where?\n\nEnvironment',
      options: [{ label: 'Staging' }, { label: 'Production' }],
    },
    { form: true, header: 'Regions', text: 'Regions', options: [{ label: 'Europe' }, { label: 'US' }], multi: true },
    { form: true, text: 'How many replicas?', options: [], custom: true },
    { form: true, header: 'Dry run', text: 'Dry run', options: [{ label: 'Yes' }, { label: 'No' }] },
  ])
  expect(schemaContent(form.requestedSchema, [['Production'], ['Europe', 'US'], ['3'], []])).toEqual({
    env: 'prod',
    regions: ['eu', 'us'],
    replicas: 3,
  })
  expect(schemaContent(form.requestedSchema, [['Staging'], [], [], ['No']])).toEqual({ env: 'staging', dry: false })
  // No properties: one question to accept with; nothing to send.
  expect(schemaQuestions({ type: 'object', properties: {} }, 'Run wipe?')).toEqual([
    { form: true, text: 'Run wipe?', options: [{ label: 'Accept' }] },
  ])
  expect(schemaContent({ type: 'object', properties: {} }, [['Accept']])).toEqual({})
})

test('import: the latest list, cut off by the kept window, leads what is kept', () => {
  const list = { type: 'todos' as const, items: [{ text: 'a', status: 'active' as const }] }
  const out = layout([
    { type: 'user', text: 'go' },
    list,
    ...Array.from({ length: IMPORT_EVENTS }, () => ({ type: 'assistant_text' as const, text: 'x' })),
  ])
  expect(out.length).toBeLessThanOrEqual(IMPORT_EVENTS + 1)
  expect(out[0]).toBe(list)
  expect(out.filter((e) => e.type === 'todos').length).toBe(1)
  expect(layout([{ type: 'user', text: 'go' }, list]).filter((e) => e.type === 'todos').length).toBe(1) // kept: not twice
})

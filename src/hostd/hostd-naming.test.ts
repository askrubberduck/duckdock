// How a chat, its workspace and its branch get their names: the prompt's or first message's line, the agent's own
// title, a rename, a free epithet-duck, and the branch rename that follows.
import { afterEach, expect, spyOn, test } from 'bun:test'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { claude } from '../adapters/claude.ts'
import { codex } from '../adapters/codex.ts'
import { fake } from '../adapters/fake.ts'
import { opencode } from '../adapters/opencode.ts'
import { DUCK_NAMES } from '../ducks.ts'
import type { AdapterFactory, Project, Session, SessionEvent, Workspace, WorkspaceStatus } from '../protocol.ts'
import { git } from './git.ts'
import {
  chat,
  CL1,
  CL2,
  claudeTranscript,
  cleanup,
  client,
  repo,
  said,
  start,
  temp,
  until,
  waitStatus,
  withClaudeDir,
} from './hostd-harness.ts'
import { titling } from './sessions-titles.ts'

afterEach(cleanup)

function titleReply(answer: string) {
  const [title = '', branch = ''] = answer.split('\n')
  return { title, branch }
}

// A codex chat's first auto title renames a fresh duck worktree's placeholder branch, and only that. Four tests, each
// its own hostd: a dozen chats with their worktrees in one went past the 15 s timeout under a full run's load.
async function renameRig() {
  const was = { ...titling }
  let reply = ''
  titling.title = async () => titleReply(reply)
  const src = await repo()
  const c = await client((await start(await temp())).path)
  const project = await c.call<Project>('project.add', { path: src })
  const ws = async (id: string) =>
    (await c.call<Workspace[]>('workspace.list', { project: project.id })).find((x) => x.id === id)!
  const fresh = async (mode = 'worktree', workspace?: string) => {
    const wid = workspace ?? (await c.call<Workspace>('workspace.create', { project: project.id, mode })).id
    return c.call<Session>('session.create', { workspace: wid, agent: 'codex', permission: 'bypass' })
  }
  // The workspace once the title came, and the branch is renamed to want or (no want) had time to be.
  const titled = async (s: Session, answer: string, title: string, want?: string) => {
    reply = answer
    await c.call('session.send', { session: s.id, text: 'please fix the login redirect that loops forever on safari' })
    const now = async () => (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!
    await until(
      async () => ((s) => s.title === title && (!want || s.workspace.branch === want))(await now()),
      5000,
      `the title ${title}`,
    )
    if (!want) await Bun.sleep(300)
    return (await now()).workspace
  }
  const current = async (dir: string) => (await git(dir, ['branch', '--show-current'])).trim()
  const restore = () => Object.assign(titling, was)
  return { src, c, ws, fresh, titled, current, restore, reply: (r: string) => (reply = r) }
}

// A fake agent binary: the fixture script under bun; --version says a v2.
async function fakeBin(script: string) {
  const bin = join(await temp(), 'agent')
  writeFileSync(
    bin,
    `#!/bin/sh\n[ "$1" = --version ] && echo 2.0.32 && exit 0\nexec ${process.execPath} ${join(import.meta.dir, '../adapters/fixtures', script)} "$@"\n`,
    { mode: 0o755 },
  )
  return bin
}

// The fake adapter, naming its session when told: a send "!title <name>" emits that name as it starts the turn. The
// message is the last paragraph: hostd's notes (a branch rename's) come before it.
const naming: AdapterFactory = async (o) => {
  const a = await fake(o)
  return {
    ...a,
    send: (text, images) => {
      const last = text.split('\n\n').at(-1)!
      if (last.startsWith('!title ')) o.emit({ type: 'title', title: last.slice(7) })
      return a.send(text, images)
    },
  }
}

const customTitles = (home: string, id: string) =>
  readFileSync(join(home, `.claude/projects/-x/${id}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l)
      } catch {
        return {}
      }
    })
    .filter((e) => e.type === 'custom-title')
    .map((e) => e.customTitle as string)

// The real adapters on their fakes: a rename goes through the running agent, and with none running, through a
// short-lived server of the agent's (as import reads it); the agent's echo changes nothing.
for (const [agent, factory, script, env, renamed] of [
  [
    'codex',
    codex,
    'fake-codex.ts',
    'FAKE_CODEX_LOG',
    (m: any, t: string) => m.method === 'thread/name/set' && m.params.threadId === 'th-1' && m.params.name === t,
  ],
  [
    'opencode',
    opencode,
    'fake-opencode.ts',
    'FAKE_OPENCODE_LOG',
    (m: any, t: string) => m.method === 'PATCH' && m.path === '/api/session/ses_fake' && m.body?.title === t,
  ],
] as const) {
  test(`a rename in duckdock renames the ${agent} session too, running or not`, async () => {
    const hd = await temp(),
      dir = await repo(),
      log = join(await temp(), 'log')
    const asked = (t: string) =>
      existsSync(log)
      && readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .some((l) => renamed(JSON.parse(l), t))
    let server = await start(hd, factory)
    let c = await client(server.path)
    await c.call('settings.setHost', {
      patch: { agents: { [agent]: { binary: await fakeBin(script), env: { [env]: log } } } },
    })
    const s = await chat(c, dir, 'folder', { agent })
    const title = async () => (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.title
    await c.call('session.send', { session: s.id, text: 'hi' })
    await waitStatus(c, s.id, 'idle')
    await c.call('session.rename', { session: s.id, title: 'Mine' })
    await until(() => asked('Mine'))
    await Bun.sleep(200)
    expect(await title()).toBe('Mine')
    c.close()
    await server.stop()
    server = await start(hd, factory)
    c = await client(server.path)
    await c.call('session.rename', { session: s.id, title: 'Mine again' })
    await until(() => asked('Mine again'))
    expect(await title()).toBe('Mine again')
    c.close()
  })
}

test("a chat's title is its prompt's first line, spaces collapsed", async () => {
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, await temp(), 'folder', {
    agent: 'codex',
    permission: 'ask',
    prompt: '\n  fix   the\tbuild \nthen the rest',
  })
  expect(s.title).toBe('fix the build')
  c.close()
})

test("an untitled chat takes its first message's line, a default-named workspace its first chat's; renames win", async () => {
  const src = await repo()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree')
  expect(s.title).toBe(s.workspace.name)
  expect(s.workspace.label).toBeUndefined()
  const get = async (id: string) => (await c.call<Session[]>('session.list')).find((x) => x.id === id)!
  const send = async (id: string, text: string) => (
    await c.call('session.send', { session: id, text }),
    waitStatus(c, id, 'idle')
  )
  await send(s.id, '\n  fix the\tlogin redirect \nthen the rest')
  expect((await get(s.id)).title).toBe('fix the login redirect')
  expect((await get(s.id)).workspace.label).toBe('fix the login redirect')
  expect(
    c.notes.some((n) => n.method === 'session' && n.params.id === s.id && n.params.title === 'fix the login redirect'),
  ).toBe(true)
  expect(
    c.notes.some(
      (n) => n.method === 'workspace' && n.params.id === s.workspace.id && n.params.label === 'fix the login redirect',
    ),
  ).toBe(true)
  await send(s.id, 'something else')
  expect((await get(s.id)).title).toBe('fix the login redirect')

  // A secret in the first message is redacted in the stored event and the title.
  await c.call('settings.setHost', { patch: { env: { GH: '${secret:GH_TOKEN}' } } })
  await c.call('secret.set', { name: 'GH_TOKEN', value: 'ghp_sekrit123' })
  const sx = await c.call<Session>('session.create', {
    workspace: (await c.call<Workspace>('workspace.create', { project: s.workspace.projectId, mode: 'worktree' })).id,
    agent: 'claude',
    permission: 'bypass',
  })
  await send(sx.id, 'push with ghp_sekrit123 now')
  expect((await get(sx.id)).title).toBe('push with ${secret:GH_TOKEN} now')
  expect(
    (await c.call<SessionEvent[]>('session.events', { session: sx.id, since: 0 })).find((e) => e.type === 'user'),
  ).toMatchObject({ text: 'push with ${secret:GH_TOKEN} now' })
  // Rotated while its agent runs: the agent restarts with the new value at the next send; the old one stays redacted
  // for the chat (GH_TOKEN:0); deleted: sends still go.
  await c.call('secret.set', { name: 'GH_TOKEN', value: 'ghp_rotated456' })
  await send(sx.id, 'old ghp_sekrit123 new ghp_rotated456')
  const texts = async () =>
    (await c.call<SessionEvent[]>('session.events', { session: sx.id, since: 0 })).flatMap((e) =>
      'text' in e ? [e.text] : [],
    )
  expect((await texts()).slice(-2)).toEqual([
    'old ${secret:GH_TOKEN:0} new ${secret:GH_TOKEN}',
    'echo: old ${secret:GH_TOKEN:0} new ${secret:GH_TOKEN}',
  ])
  // Rotated again: each old value keeps its label, the one just left behind takes the next
  await c.call('secret.set', { name: 'GH_TOKEN', value: 'ghp_third789' })
  await send(sx.id, 'ghp_sekrit123 ghp_rotated456 ghp_third789')
  expect((await texts()).at(-1)).toBe('echo: ${secret:GH_TOKEN:0} ${secret:GH_TOKEN:1} ${secret:GH_TOKEN}')
  await c.call('secret.set', { name: 'GH_TOKEN', value: 'ghp_rotated456' })
  await c.call('secret.delete', { name: 'GH_TOKEN' })
  await send(sx.id, 'still here')
  expect((await texts()).at(-1)).toBe('echo: still here')
  await c.call('secret.set', { name: 'GH_TOKEN', value: 'ghp_rotated456' }) // the chats below start agents

  // Renamed before its first message: kept. A second chat titles itself; the label stays the first's.
  const s2 = await c.call<Session>('session.create', {
    workspace: s.workspace.id,
    agent: 'claude',
    permission: 'bypass',
  })
  for (const title of ['', '   ', 'x'.repeat(101), 5])
    await expect(c.call('session.rename', { session: s2.id, title })).rejects.toThrow(
      'title must be 1 to 100 characters',
    )
  expect((await c.call<Session>('session.rename', { session: s2.id, title: '  Cookie \n flags ' })).title).toBe(
    'Cookie flags',
  )
  await send(s2.id, 'review the cookies')
  expect((await get(s2.id)).title).toBe('Cookie flags')
  expect((await get(s2.id)).workspace.label).toBe('fix the login redirect')

  for (const label of ['', ' ', 'y'.repeat(101), null])
    await expect(c.call('workspace.rename', { id: s.workspace.id, label })).rejects.toThrow(
      'label must be 1 to 100 characters',
    )
  const w = await c.call<Workspace>('workspace.rename', { id: s.workspace.id, label: ' Login  work ' })
  expect([w.label, w.name, w.branch]).toEqual(['Login work', s.workspace.name, s.workspace.branch])
  expect((await get(s.id)).workspace.label).toBe('Login work')
  await expect(c.call('project.rename', { id: s.workspace.projectId, name: ' ' })).rejects.toThrow(
    'name must be 1 to 100 characters',
  )
  expect((await c.call<Project>('project.rename', { id: s.workspace.projectId, name: ' My  repo ' })).name).toBe(
    'My repo',
  )
  expect((await c.call<Project[]>('project.list')).find((x) => x.id === s.workspace.projectId)?.name).toBe('My repo')

  // A named workspace keeps no automatic label.
  const named = await c.call<Workspace>('workspace.create', {
    project: s.workspace.projectId,
    mode: 'worktree',
    name: 'feature',
  })
  const s3 = await c.call<Session>('session.create', {
    workspace: named.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'add the feature',
  })
  expect(s3.title).toBe('add the feature')
  expect((await get(s3.id)).workspace.label).toBeUndefined()

  // A label given with the workspace (a ticket's title): checked as workspace.rename's, before anything is made.
  await expect(
    c.call('workspace.create', { project: s.workspace.projectId, mode: 'worktree', label: ' ' }),
  ).rejects.toThrow('label must be 1 to 100 characters')
  const ticket = await c.call<Workspace>('workspace.create', {
    project: s.workspace.projectId,
    mode: 'worktree',
    name: 'eng-7-login',
    label: ' Fix  the login ',
  })
  expect([
    ticket.label,
    (await c.call<Workspace[]>('workspace.list', {})).find((x) => x.id === ticket.id)?.label,
  ]).toEqual(['Fix the login', 'Fix the login'])
  c.close()
}, 30_000) // four worktrees and five turns in a row: past the default 15 s under load (DD-182)

test("a codex chat's long first message gets a short title later, the workspace label too; renames, races and failures keep theirs", async () => {
  const asked: { text: string; answer: (t: string) => void; fail: (e: Error) => void; signal: AbortSignal }[] = []
  const was = { ...titling }
  titling.title = (o) =>
    new Promise((answer, fail) =>
      asked.push({ text: o.text, answer: (t) => answer(titleReply(t)), fail, signal: o.signal }),
    )
  try {
    const src = await repo()
    const c = await client((await start(await temp(), naming)).path)
    const get = async (id: string) => (await c.call<Session[]>('session.list')).find((x) => x.id === id)!
    const fresh = async (ws?: string) =>
      ws
        ? c.call<Session>('session.create', { workspace: ws, agent: 'codex', permission: 'bypass' })
        : chat(c, src, 'worktree', { agent: 'codex' })
    const send = (id: string, text: string) => c.call('session.send', { session: id, text })

    // Answered after the turn: title and the label taken from it change; quotes and the trailing period go.
    await c.call('settings.setHost', { patch: { env: { GH: '${secret:GH_TOKEN}' } } })
    await c.call('secret.set', { name: 'GH_TOKEN', value: 'ghp_sekrit123' })
    const s = await fresh()
    await send(s.id, 'please fix the login redirect that loops forever on safari')
    await waitStatus(c, s.id, 'idle')
    expect((await get(s.id)).title).toBe('please fix the login redirect that loops forever on safari')
    expect(asked.length).toBe(1)
    expect(asked[0]!.text).toBe('please fix the login redirect that loops forever on safari')
    asked[0]!.answer('"Fix Safari\'s login loop".\nextra')
    await until(async () => (await get(s.id)).title === "Fix Safari's login loop")
    expect((await get(s.id)).workspace.label).toBe("Fix Safari's login loop")
    expect(
      c.notes.some(
        (n) =>
          n.method === 'workspace' && n.params.id === s.workspace.id && n.params.label === "Fix Safari's login loop",
      ),
    ).toBe(true)
    await send(s.id, 'and now something else entirely with many words in it')
    await waitStatus(c, s.id, 'idle')
    expect(asked.length).toBe(1) // only the first message

    // Short messages are their own title: no call.
    const short = await fresh(s.workspace.id)
    await send(short.id, 'fix the login typo please')
    expect((await get(short.id)).title).toBe('fix the login typo please')
    expect(asked.length).toBe(1)

    // A rename while the call is pending wins, even to the same text; the label stays the first chat's.
    const r = await fresh(s.workspace.id)
    await send(r.id, 'review the cookie handling in the auth middleware please')
    expect(asked.length).toBe(2)
    await c.call('session.rename', {
      session: r.id,
      title: 'review the cookie handling in the auth middleware please',
    })
    expect(asked[1]!.signal.aborted).toBe(true)
    asked[1]!.answer('Cookie review')
    await Bun.sleep(50)
    expect((await get(r.id)).title).toBe('review the cookie handling in the auth middleware please')

    // A failure or an empty answer keeps the first line.
    const x = await fresh(s.workspace.id)
    await send(x.id, 'push the branch with ghp_sekrit123 to the fork now')
    expect(asked.at(-1)!.text).toBe('push the branch with ${secret:GH_TOKEN} to the fork now')
    asked.at(-1)!.answer('Push ghp_sekrit123 branch')
    await until(async () => (await get(x.id)).title === 'Push ${secret:GH_TOKEN} branch')

    for (const end of [
      (a: (typeof asked)[0]) => a.fail(new Error('not logged in')),
      (a: (typeof asked)[0]) => a.answer(' .. '),
    ]) {
      const f = await fresh(s.workspace.id)
      await send(f.id, 'rewrite the readme intro to sound less formal')
      end(asked.at(-1)!)
      await Bun.sleep(50)
      expect((await get(f.id)).title).toBe('rewrite the readme intro to sound less formal')
    }

    const a = await fresh(s.workspace.id)
    await send(a.id, '/review the changes to the login redirect')
    await waitStatus(c, a.id, 'idle')
    const before = asked.length
    expect((await get(a.id)).title).toBe(a.workspace.name)
    await send(a.id, '!title A name from Codex takes priority')
    await waitStatus(c, a.id, 'idle')
    expect(asked).toHaveLength(before + 1)
    expect(asked.at(-1)!.signal.aborted).toBe(true)
    asked.at(-1)!.answer('Late model title')
    expect((await get(a.id)).title).toBe('A name from Codex takes priority')

    // A timeout aborts the call.
    titling.timeoutMs = 20
    const t = await fresh(s.workspace.id)
    await send(t.id, 'add a timeout to the fetch helper and its callers')
    await until(async () => asked.at(-1)!.signal.aborted)
    c.close()
  } finally {
    Object.assign(titling, was)
  }
})

test("a codex chat's first auto title renames a fresh duck worktree's placeholder branch; a second chat does not; taken: -2", async () => {
  const r = await renameRig()
  try {
    const { c, ws, fresh, titled, current } = r
    let s = await fresh()
    let w = s.workspace
    expect(w.branch).toBe(`duckdock/${w.name}`)
    expect(
      (
        await titled(
          s,
          'Fix Safari login loop\n`fix-safari-login-loop`',
          'Fix Safari login loop',
          'duckdock/fix-safari-login-loop',
        )
      ).branch,
    ).toBe('duckdock/fix-safari-login-loop')
    expect([await current(w.dir), (await ws(w.id)).name, (await ws(w.id)).dir]).toEqual([
      'duckdock/fix-safari-login-loop',
      w.name,
      w.dir,
    ])
    expect(
      c.notes.some(
        (n) => n.method === 'workspace' && n.params.id === w.id && n.params.branch === 'duckdock/fix-safari-login-loop',
      ),
    ).toBe(true)
    // DD-248: the chat gets one line, and its agent the new name on the next send.
    const evs = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
    expect(evs.filter((e) => e.type === 'branch_switch')).toMatchObject([
      { from: `duckdock/${w.name}`, to: 'duckdock/fix-safari-login-loop', rename: true },
    ])
    await waitStatus(c, s.id, 'idle', 5000)
    await c.call('session.send', { session: s.id, text: 'push it' })
    await until(
      async () =>
        (await c.call<SessionEvent[]>('session.events', { session: s.id, since: evs.length })).some(
          (e) =>
            e.type === 'assistant_text'
            && e.text.includes(
              `[duckdock: workspace branch renamed from duckdock/${w.name} to duckdock/fix-safari-login-loop]`,
            ),
        ),
      5000,
      'the rename note',
    )
    // A second chat there does not rename again.
    expect((await titled(await fresh('worktree', w.id), 'Other work\nother-work-here', 'Other work')).branch).toBe(
      'duckdock/fix-safari-login-loop',
    )

    // Taken: -2.
    s = await fresh()
    w = s.workspace
    expect(
      (await titled(s, 'Fix it again\nfix-safari-login-loop', 'Fix it again', 'duckdock/fix-safari-login-loop-2'))
        .branch,
    ).toBe('duckdock/fix-safari-login-loop-2')
    c.close()
  } finally {
    r.restore()
  }
})

test("a codex chat's auto title with a bad slug (or none) keeps the branch; the title still applies", async () => {
  const r = await renameRig()
  try {
    for (const answer of [
      'Login loop fix\nFix Login Loop!',
      'Login loop fix\nfix',
      'Login loop fix\nfix--loop',
      'Login loop fix',
    ]) {
      const s = await r.fresh()
      expect((await r.titled(s, answer, 'Login loop fix')).branch).toBe(`duckdock/${s.workspace.name}`)
    }
    r.c.close()
  } finally {
    r.restore()
  }
})

test("a codex chat's auto title keeps a branch checked out elsewhere, renamed, with an upstream or an origin copy, or a folder's", async () => {
  const r = await renameRig()
  try {
    const { src, fresh, titled, current } = r
    let name = ''
    for (const before of [
      (d: string) => git(d, ['checkout', '-qb', 'mine']),
      (d: string) => git(d, ['branch', '-m', 'theirs']),
      (d: string) =>
        git(d, ['branch', '--set-upstream-to=master']).catch(() => git(d, ['branch', '--set-upstream-to=main'])),
      async (d: string) => void (await git(d, ['update-ref', `refs/remotes/origin/duckdock/${name}`, 'HEAD'])),
    ]) {
      const s = await fresh()
      const w = s.workspace
      name = w.name
      await before(w.dir)
      expect((await titled(s, 'Kept branch\nkept-branch', 'Kept branch')).branch).toBe(`duckdock/${w.name}`)
      expect(await current(w.dir)).not.toBe('duckdock/kept-branch')
    }

    // A folder workspace's branch (the one checked out in the project) is not renamed.
    const s = await fresh('folder')
    expect((await titled(s, 'Folder work\nfolder-work', 'Folder work')).branch).toBe(await current(src))
    expect(await current(src)).not.toBe('folder-work')
    r.c.close()
  } finally {
    r.restore()
  }
})

test('a slow branch rename leaves sends and new chats free; workspace.remove deletes the renamed branch', async () => {
  const r = await renameRig()
  try {
    const { src, c, ws, fresh, titled } = r
    // git branch -m held up by a wrapper on PATH.
    const bin = await temp(),
      mark = join(bin, 'renaming')
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\n[ "$1" = branch ] && [ "$2" = -m ] && touch ${mark} && sleep 1\nexec ${Bun.which('git')} "$@"\n`,
      { mode: 0o755 },
    )
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    let s: Session
    try {
      s = await fresh()
      const w = s.workspace
      r.reply('Slow rename\nslow-rename-here')
      await c.call('session.send', {
        session: s.id,
        text: 'please fix the login redirect that loops forever on safari',
      })
      await until(() => existsSync(mark), 5000, 'the rename started')
      await waitStatus(c, s.id, 'idle')
      await c.call('session.send', { session: s.id, text: 'more' })
      await c.call<Session>('session.create', { workspace: w.id, agent: 'codex', permission: 'bypass' })
      expect((await ws(w.id)).branch).toBe(`duckdock/${w.name}`) // still renaming
      await until(async () => (await ws(w.id)).branch === 'duckdock/slow-rename-here', 5000, 'the branch renamed')
    } finally {
      process.env.PATH = path
    }
    await waitStatus(c, s.id, 'idle')

    s = await fresh()
    const w = s.workspace
    expect((await titled(s, 'Remove me\nremove-me-later', 'Remove me', 'duckdock/remove-me-later')).branch).toBe(
      'duckdock/remove-me-later',
    )
    await waitStatus(c, s.id, 'idle')
    await c.call('workspace.remove', { id: w.id })
    expect((await git(src, ['branch', '--list', 'duckdock/remove-me-later'])).trim()).toBe('')
    c.close()
  } finally {
    r.restore()
  }
})

test('a restart adopts the branch a rename cut short left checked out', async () => {
  const src = await repo()
  const home = await temp()
  let server = await start(home)
  let c = await client(server.path)
  const s = await chat(c, src, 'worktree')
  c.close()
  await server.stop()
  await git(s.workspace.dir, ['branch', '-m', 'duckdock/cut-short']) // git renamed, the db did not
  server = await start(home)
  c = await client(server.path)
  const now = async () => (await c.call<Workspace[]>('workspace.list')).find((x) => x.id === s.workspace.id)!.branch
  await until(async () => (await now()) === 'duckdock/cut-short', 3000, 'the rename adopted')
  await c.call('workspace.remove', { id: s.workspace.id })
  expect((await git(src, ['branch', '--list', 'duckdock/cut-short'])).trim()).toBe('')
  c.close()
})

test("a worktree's branch follows a checkout outside duckdock; a branch it checked out is not its own to remove", async () => {
  const src = await repo()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree')
  const now = async () => (await c.call<Workspace[]>('workspace.list')).find((x) => x.id === s.workspace.id)!.branch
  await git(s.workspace.dir, ['checkout', '-qb', 'feature'])
  expect((await c.call<WorkspaceStatus>('workspace.status', { id: s.workspace.id })).branch).toBe('feature')
  await until(async () => (await now()) === 'feature', 3000, 'the checkout seen')
  await git(s.workspace.dir, ['checkout', '-q', '--detach'])
  await c.call('workspace.status', { id: s.workspace.id })
  expect(await now()).toBe('feature') // detached: the last one stays
  await c.call('workspace.remove', { id: s.workspace.id })
  expect((await git(src, ['branch', '--list', 'feature'])).trim()).toBe('feature')
  c.close()
})

test('new worktrees take a free epithet-duck for name, branch and dir from a random point; then -2; the first chat still labels them', async () => {
  const src = await repo()
  const home = await temp()
  const server = await start(home)
  const c = await client(server.path)
  const project = await c.call<Project>('project.add', { path: src })
  const ws = (o: object = {}) => c.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', ...o })
  const rnd = spyOn(Math, 'random').mockReturnValue(0) // the scan from DUCK_NAMES[0]
  let w2: Workspace
  try {
    await git(src, ['branch', 'duckdock/brave-mallard']) // a branch has it
    const w1 = await ws()
    expect([w1.name, w1.branch, w1.dir]).toEqual([
      'brave-teal',
      'duckdock/brave-teal',
      join(home, 'wt', `${project.name}-brave-teal`),
    ])
    expect(w1.id).toMatch(/^[0-9a-f]{8}$/)
    expect((await ws({ name: 'brave-eider' })).branch).toBe('duckdock/brave-eider') // a workspace has it
    mkdirSync(join(home, 'wt', `${project.name}-brave-pintail`), { recursive: true }) // a dir has it
    await c.call('workspace.archive', { id: (await ws({ name: 'brave-wigeon' })).id }) // an archived workspace has it
    w2 = await ws()
    expect(w2.name).toBe('brave-gadwall')
    const pair = await Promise.all([ws(), ws()]) // picks in flight don't collide
    expect(pair.map((w) => w.name).sort()).toEqual(['brave-merganser', 'brave-scaup'])
    rnd.mockReturnValue(0.5) // another point: the scan starts there
    expect((await ws()).name).toBe(DUCK_NAMES[DUCK_NAMES.length / 2]!)
    rnd.mockReturnValue(0)
    const head = (await git(src, ['rev-parse', 'HEAD'])).trim() // every name a branch: -2
    const refs = Bun.spawnSync(['git', 'update-ref', '--stdin'], {
      cwd: src,
      stdin: Buffer.from(DUCK_NAMES.map((d) => `update refs/heads/duckdock/${d} ${head}\n`).join('')),
    })
    expect(refs.exitCode).toBe(0)
    expect((await ws()).branch).toBe('duckdock/brave-mallard-2')
  } finally {
    rnd.mockRestore()
  }

  const s = await c.call<Session>('session.create', {
    workspace: w2.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'tidy the readme',
  })
  await waitStatus(c, s.id, 'idle')
  expect((await c.call<Workspace[]>('workspace.list')).find((w) => w.id === w2.id)?.label).toBe('tidy the readme')
  c.close()
})

test("a chat takes its agent's own name for it, the label and a fresh duck worktree's branch too; a duckdock rename wins", async () => {
  const was = { ...titling }
  let asked = 0
  titling.title = async () => (asked++, titleReply('Never\nnever-used'))
  try {
    const src = await repo()
    const c = await client((await start(await temp(), naming)).path)
    const get = async (id: string) => (await c.call<Session[]>('session.list')).find((x) => x.id === id)!
    let last: Session | undefined
    const untilSession = (f: (s: Session) => boolean, id: string) =>
      until(async () => f((last = await get(id))), 10_000, `session ${id}`).catch((e: Error) => {
        throw new Error(`${e.message}: ${JSON.stringify(last)}`)
      })
    const s = await chat(c, src, 'worktree')
    await c.call('session.send', { session: s.id, text: '!title Fix the Safari login loop that never ends' })
    await untilSession(
      (x) =>
        x.title === 'Fix the Safari login loop that never ends'
        && x.workspace.branch === 'duckdock/fix-the-safari-login-loop',
      s.id,
    )
    expect((await get(s.id)).workspace).toMatchObject({
      label: 'Fix the Safari login loop that never ends',
      name: s.workspace.name,
      dir: s.workspace.dir,
    })
    await waitStatus(c, s.id, 'idle')

    // A later name from the agent (a rename in it) follows, with the label; the branch stays.
    await c.call('session.send', { session: s.id, text: '!title Login loop, part 2' })
    await untilSession((x) => x.title === 'Login loop, part 2', s.id)
    expect((await get(s.id)).workspace).toMatchObject({
      label: 'Login loop, part 2',
      branch: 'duckdock/fix-the-safari-login-loop',
    })
    await waitStatus(c, s.id, 'idle')

    // Renamed in duckdock, and the agent cannot take it (the fake's is no claude session): the agent's names wait.
    await c.call('session.rename', { session: s.id, title: 'Mine' })
    await c.call('session.send', { session: s.id, text: "!title The agent's name" })
    await waitStatus(c, s.id, 'idle')
    expect((await get(s.id)).title).toBe('Mine')

    // A name without an ascii letter makes no slug: the branch stays.
    const r = await chat(c, src, 'worktree')
    await c.call('session.send', { session: r.id, text: '!title Стенд 1' })
    await untilSession((x) => x.title === 'Стенд 1', r.id)
    await waitStatus(c, r.id, 'idle')
    await Bun.sleep(200)
    expect((await get(r.id)).workspace.branch).toBe(`duckdock/${r.workspace.name}`)
    expect(asked).toBe(0) // claude names its sessions: no title call of hostd's own
    c.close()
  } finally {
    Object.assign(titling, was)
  }
})

// The real claude adapter on fixtures/fake-claude.ts, its session's transcript in a temp claude config dir.
test("a claude chat takes claude's name for its session, read from its transcript through the SDK at a turn's end", async () => {
  const home = await temp(),
    dir = await repo()
  claudeTranscript(home, CL1, dir, [said('hi'), { type: 'ai-title', aiTitle: 'Greeting the user', sessionId: CL1 }])
  await withClaudeDir(home, async () => {
    const c = await client((await start(await temp(), claude)).path)
    await c.call('settings.setHost', {
      patch: { agents: { claude: { binary: await fakeBin('fake-claude.ts'), env: { FAKE_CLAUDE_SESSION: CL1 } } } },
    })
    const s = await chat(c, dir, 'folder')
    await c.call('session.send', { session: s.id, text: 'hi' })
    await waitStatus(c, s.id, 'idle')
    const title = async () => (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.title
    await until(async () => (await title()) === 'Greeting the user', 5000, 'the title Greeting the user')
    // A rename in duckdock is claude's too (a custom-title in its transcript); its echo at the next turn's end changes
    // nothing, and a later /rename in claude follows again.
    await c.call('session.rename', { session: s.id, title: 'Mine' })
    await until(() => customTitles(home, CL1).includes('Mine'))
    await c.call('session.send', { session: s.id, text: 'again' })
    await waitStatus(c, s.id, 'idle')
    await Bun.sleep(200)
    expect(await title()).toBe('Mine')
    appendFileSync(
      join(home, `.claude/projects/-x/${CL1}.jsonl`),
      JSON.stringify({ type: 'custom-title', customTitle: "Claude's", sessionId: CL1 }) + '\n',
    )
    await c.call('session.send', { session: s.id, text: 'more' })
    await until(async () => (await title()) === "Claude's", 5000, "the title Claude's")
    c.close()
  })
})

test("a chat renamed before its first message keeps the name over claude's first title, across a hostd restart", async () => {
  const home = await temp(),
    dir = await repo(),
    hd = await temp()
  claudeTranscript(home, CL2, dir, [said('hi'), { type: 'ai-title', aiTitle: 'Greeting the user', sessionId: CL2 }])
  await withClaudeDir(home, async () => {
    let server = await start(hd, claude)
    let c = await client(server.path)
    await c.call('settings.setHost', {
      patch: { agents: { claude: { binary: await fakeBin('fake-claude.ts'), env: { FAKE_CLAUDE_SESSION: CL2 } } } },
    })
    const s = await chat(c, dir, 'folder')
    await c.call('session.rename', { session: s.id, title: 'Mine' })
    c.close()
    await server.stop()
    server = await start(hd, claude)
    c = await client(server.path)
    // The first turn's end reads the session's name: its ai title, or duckdock's once claude has it.
    for (const text of ['hi', 'again']) {
      await c.call('session.send', { session: s.id, text })
      await waitStatus(c, s.id, 'idle')
    }
    await Bun.sleep(200)
    expect((await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.title).toBe('Mine')
    await until(() => customTitles(home, CL2).includes('Mine'))
    c.close()
  })
})

test('workspace ticket survives a branch rename and restart, rejects a stale replacement and detaches', async () => {
  const home = await temp(),
    path = await repo()
  const server = await start(home),
    a = await client(server.path),
    b = await client(server.path)
  const project = await a.call<Project>('project.add', { path })
  const ticket: Workspace['ticket'] = { tracker: 'jira', key: 'DD-11' }
  const w = await a.call<Workspace>('workspace.create', {
    project: project.id,
    mode: 'worktree',
    name: 'sturdy-musk-2',
    ticket,
  })
  expect(w.ticket).toEqual(ticket)
  await expect(
    a.call('workspace.create', {
      project: project.id,
      mode: 'worktree',
      branch: w.branch,
      ticket: { tracker: 'linear', key: 'DD-11' },
    }),
  ).rejects.toMatchObject({ kind: 'stale' })
  const next = { tracker: 'linear', key: 'ENG-12' }
  await a.call('workspace.setTicket', { id: w.id, expected: ticket, ticket: next })
  await expect(b.call('workspace.setTicket', { id: w.id, expected: ticket, ticket: null })).rejects.toMatchObject({
    kind: 'stale',
  })
  await git(w.dir, ['branch', '-m', 'plain'])
  await a.call('workspace.status', { id: w.id })
  await until(async () => (await a.call<Workspace[]>('workspace.list')).find((x) => x.id === w.id)?.branch === 'plain')
  a.close()
  b.close()
  await server.stop()
  const c = await client((await start(home)).path)
  expect(
    (await c.call<Workspace[]>('workspace.list', { project: project.id })).find((x) => x.id === w.id),
  ).toMatchObject({ branch: 'plain', ticket: next })
  expect((await c.call<Workspace>('workspace.setTicket', { id: w.id, expected: next, ticket: null })).ticket).toBeNull()
  c.close()
})

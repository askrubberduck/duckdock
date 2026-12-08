// The host's secrets: stored 0600 and write-only, read fail-closed, and redacted from everything that leaves hostd.
import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { AGENT_TRAITS } from '../agents.ts'
import { readDock } from '../client/prefs.ts'
import { asProjectId } from '../ids.ts'
import {
  AGENTS,
  type AdapterFactory,
  type AdapterStart,
  type AgentKind,
  isKind,
  type Project,
  type Session,
  type SessionEvent,
  type SettingsView,
  type Trust,
  type Workspace,
} from '../protocol.ts'
import { ENV_ONLY_HOST } from '../settings-schema.ts'
import { openDb } from './db.ts'
import { git } from './git.ts'
import { cleanup, client, readBlob, repo, settingsEnv, start, temp, until, waitStatus } from './hostd-harness.ts'
import { redact } from './redact.ts'
import { secretLayers, secretStore } from './secrets.ts'
import { BOARD_RULES } from './sessions-board.ts'
import { STYLE_TEXT } from './settings-layers.ts'
import { createSettings } from './settings.ts'

afterEach(cleanup)

const WRITING = STYLE_TEXT.askrubberduck

// A chat's instructions: the settings' part, then the board's rules (sessions-turns.ts).
const ins = (x: string) => `${x}\n\n${BOARD_RULES}`

// hostd with an adapter that records what it was started with.
async function hostd(adapter: AdapterFactory = fake, home?: string) {
  home ??= await temp()
  const starts: AdapterStart[] = []
  const c = await client((await start(home, (o) => (starts.push(o), adapter(o)))).path)
  // Approves the project file exactly as settings.get shows it.
  const trust = async (project: string) => {
    const v = await c.call<SettingsView>('settings.get', { project })
    return c.call<Trust>('settings.trust', { project, hash: v.trust!.hash })
  }
  return { ...c, home, starts, trust }
}

const A = 'alpha-key-0123',
  B = '0123-beta-key' // B starts with A's end
async function twoSecrets(adapter?: AdapterFactory) {
  const h = await hostd(adapter)
  await h.call('secret.set', { name: 'A', value: A })
  await h.call('secret.set', { name: 'B', value: B })
  return h
}

// Two hosts with a copy of one repository, its origin in two forms.
async function repoHosts() {
  const withOrigin = async (url: string) => {
    const d = await repo()
    await git(d, ['remote', 'add', 'origin', url])
    return d
  }
  const [a, b] = [await hostd(), await hostd()]
  const pa = await a.call<Project>('project.add', { path: await withOrigin('git@github.com:Me/x.git') })
  const pb = await b.call<Project>('project.add', { path: await withOrigin('https://github.com/me/x') })
  return { a, b, pa, pb }
}

test('secrets: 0600, list never returns values, loose perms are fixed, names validated', async () => {
  const home = await temp()
  const s = secretLayers(home)
  s.set({ name: 'API_TOKEN', value: 'hunter2' })
  const path = join(home, 'secrets.json')
  expect(statSync(path).mode & 0o777).toBe(0o600)
  const list = s.list()
  expect(list.map((x) => x.name)).toEqual(['API_TOKEN'])
  expect(JSON.stringify(list)).not.toContain('hunter2')
  chmodSync(path, 0o644)
  expect(s.list().length).toBe(1)
  expect(statSync(path).mode & 0o777).toBe(0o600)
  expect(() => s.set({ name: 'lower', value: 'x' })).toThrow(/secret name/)
  expect(() => s.set({ name: '../X', value: 'x' })).toThrow(/secret name/)
  expect(s.resolve({ A: 'Bearer ${secret:API_TOKEN}' })).toEqual({ A: 'Bearer hunter2' })
  expect(() => s.resolve({ A: '${secret:NOPE}' })).toThrow('missing secret NOPE (used by env A)')
  s.delete({ name: 'API_TOKEN' })
  expect(s.list()).toEqual([])
  expect(statSync(path).mode & 0o777).toBe(0o600)
})

test('secret RPCs are write-only', async () => {
  const h = await hostd()
  await h.call('secret.set', { name: 'K', value: 'v4lue' })
  const list = await h.call('secret.list')
  expect(list).toEqual([{ name: 'K', updatedAt: expect.any(Number) }])
  expect(JSON.stringify(await h.call('settings.get'))).not.toContain('v4lue')
  await expect(h.call('secret.set', { name: 'bad-name', value: 'x' })).rejects.toThrow(/secret name/)
  await h.call('secret.delete', { name: 'K' })
  expect(await h.call('secret.list')).toEqual([])
})

test('secret values are redacted from stored and broadcast events and adapter errors', async () => {
  const leaky: AdapterFactory = async (o) => {
    const a = await fake(o)
    return {
      ...a,
      send: (t) =>
        t === 'leak'
          ? (o.emit({
              type: 'tool_result',
              id: 'x',
              output: `env: ${o.env!.TOKEN} and ${o.env!.SHORT}`,
              isError: false,
            }),
            o.emit({ type: 'assistant_text', text: `C:\\${o.env!.BS} \\\nback-slashed\\` }),
            o.emit({ type: 'exit', message: `died with "${o.env!.TOKEN}"` }))
          : a.send(t),
    }
  }
  const src = await repo()
  const h = await hostd(leaky)
  await h.call('secret.set', { name: 'TOK', value: 'sk-"long\\secret' })
  await h.call('secret.set', { name: 'S', value: 'short' })
  await h.call('secret.set', { name: 'B', value: '\\nback-slashed\\' }) // backslash-n, not a newline
  await h.call('settings.setHost', {
    patch: { env: { TOKEN: '${secret:TOK}', SHORT: '${secret:S}', BS: '${secret:B}' } },
  })
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  await h.call('session.events', { session: s.id, since: 0 })
  await h.call('session.send', { session: s.id, text: 'leak' })
  await until(() => h.notes.some((n) => n.method === 'event' && n.params.type === 'error'))
  const events = await h.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  const broadcast = h.notes.filter((n) => n.method === 'event').map((n) => n.params)
  for (const list of [events, broadcast]) {
    const text = JSON.stringify(list)
    expect(text).not.toContain('long\\\\secret')
    expect(list.find((e: any) => e.type === 'tool_result')).toMatchObject({ output: 'env: ${secret:TOK} and short' }) // < 8 chars: kept
    expect(list.find((e: any) => e.type === 'error')).toMatchObject({ message: 'died with "${secret:TOK}"' })
    // A real occurrence after a backslash is redacted; backslash, newline, rest is not the secret.
    expect(list.find((e: any) => e.type === 'assistant_text')).toMatchObject({
      text: 'C:\\${secret:B} \\\nback-slashed\\',
    })
  }
  const db = new Database(join(h.home, 'state.db'), { readonly: true }) // at rest too: session.events redacts on read
  const rows = JSON.stringify(db.query('select * from events').all())
  expect([rows.includes('${secret:TOK}'), rows.includes('long')]).toEqual([true, false])
  db.close()
})

test('a failed adapter start is redacted in the error returned to the caller', async () => {
  const failing: AdapterFactory = async (o) => {
    throw new Error(`bad token ${o.env!.TOKEN}`)
  }
  const src = await repo()
  const h = await hostd(failing)
  await h.call('secret.set', { name: 'TOK', value: 'sk-very-secret' })
  await h.call('settings.setHost', { patch: { env: { TOKEN: '${secret:TOK}' } } })
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  const err = await h.call('session.send', { session: s.id, text: 'x' }).catch((e: Error) => e.message)
  expect(err).toContain('bad token ${secret:TOK}')
  expect(JSON.stringify(await h.call('session.events', { session: s.id, since: 0 }))).not.toContain('sk-very-secret')
})

test('hostd home is 0700 and the DB 0600; corrupt secrets.json is not quoted', async () => {
  const home = await temp()
  chmodSync(home, 0o755)
  await hostd(fake, home)
  expect(statSync(home).mode & 0o777).toBe(0o700)
  expect(statSync(join(home, 'state.db')).mode & 0o777).toBe(0o600)

  writeFileSync(join(home, 'secrets.json'), '{"A": {"value": "hunter2-leak', { mode: 0o600 })
  const s = secretStore(home)
  expect(() => s.list()).toThrow(/^(?![\s\S]*hunter2)[\s\S]*secrets\.json is not valid JSON/)
})

test('secrets.json that does not read fails closed: kind settings, redaction keeps the last good values; against its schema every value in it is still redacted; a chmod is seen both ways', async () => {
  const home = await temp()
  const s = secretLayers(home),
    path = join(home, 'secrets.json')
  s.set({ name: 'TOK', value: 'hunter2-good' })
  expect(s.values()).toEqual({ TOK: 'hunter2-good' })
  for (const bad of ['{"TOK": {"value": "hunter2-cut', '{"TOK": {"value": 7, "updatedAt": 1}}']) {
    writeFileSync(path, bad, { mode: 0o600 })
    expect(s.values()).toMatchObject({ TOK: 'hunter2-good' }) // what running agents got stays redacted
    expect(s.error()).toContain(path)
    expect(s.error()).not.toContain('hunter2')
    for (const read of [() => s.resolve({ A: 'x' }), () => s.value('TOK')]) {
      const e = (() => {
        try {
          read()
        } catch (e) {
          return e
        }
      })()
      expect(isKind(e, 'settings')).toBe(true)
    }
    expect(() => s.set({ name: 'B', value: 'b' })).toThrow(path) // never written over
  }
  rmSync(path)
  expect([s.error(), s.values()]).toEqual([undefined, {}])

  writeFileSync(path, '{"TOK": {"value": "hunter2-tok", "updatedAt": 1}, "BAD": {"value": 42}}', { mode: 0o600 })
  // none good now: the file against its schema
  const hidden = (x: string) => redact(x, s.values(), s.strays())
  expect(hidden('a hunter2-tok b')).toBe('a ${secret:?} b') // a marker that names no secret
  // not JSON: every fragment, whatever its key, a cut last one, each line of one a raw newline breaks
  writeFileSync(
    path,
    '{"TOK": {"value": "hunter2-tok"}, "X": {"token": "hunter2-token"}, "Y": {"value": "line-one-x\\\nline-two-secret"}, "NEW": {"value": "hunter2-new',
    { mode: 0o600 },
  )
  for (const v of ['hunter2-tok', 'hunter2-token', 'line-two-secret', 'hunter2-new']) expect(hidden(v)).not.toContain(v)
  expect(hidden('updatedAt value TOK')).toBe('updatedAt value TOK') // the schema's words and short strings hide nothing
  // beside an invalid entry, each value as redaction takes a valid file's: whole, decoded, by its lines, any word
  const values = ['abcd efgh', 'abcd:efgh', 'abcd"efgh', 'abcd\nefgh', 'abcd2efgh', 'ab12\nlonger-line', 'updatedAt']
  const file = Object.fromEntries(values.map((value, i) => [`S${i}`, { value, updatedAt: 1 }]))
  writeFileSync(path, JSON.stringify({ ...file, BAD: { value: 42 } }).replace('abcd2efgh', 'abcd\\u0032efgh'), {
    mode: 0o600,
  })
  for (const v of [...values.flatMap((v) => [v, ...v.split('\n')]), 'abcd2efgh'])
    if (v.length >= 4) expect(hidden(`<${v}>`)).not.toContain(v)
  // a trailing backslash, a key holding the secret: neither escapes, and the error quotes neither
  writeFileSync(path, '{"hunter2-key-secret": {"value": "hunter2-tail\\', { mode: 0o600 })
  for (const v of ['hunter2-tail', 'hunter2-key-secret']) expect(hidden(v)).not.toContain(v)
  writeFileSync(path, '{"hunter2-key-secret": {"value": "x", "updatedAt": 1}}', { mode: 0o600 })
  expect(s.error()).toBe(`${path} is invalid: an entry fails the schema`)
  writeFileSync(path, '{"TOK": {"value": "hunter2-tok", "updatedAt": 1}}', { mode: 0o600 })
  expect(s.value('TOK')).toBe('hunter2-tok')
  chmodSync(path, 0o000)
  expect(() => s.value('TOK')).toThrow(path)
  expect(s.values()).toEqual({ TOK: 'hunter2-tok' })
  chmodSync(path, 0o600)
  expect([s.error(), s.value('TOK')]).toEqual([undefined, 'hunter2-tok'])
  // the last good values and the broken file's strings side by side: no name overwrites another
  s.set({ name: 'TOK_NOW', value: 'hunter2-other' })
  expect(s.value('TOK_NOW')).toBe('hunter2-other') // read: the last good values hold it
  writeFileSync(path, '{"TOK": {"value": "hunter2-rotated"}}', { mode: 0o600 })
  for (const v of ['hunter2-tok', 'hunter2-other', 'hunter2-rotated']) expect(hidden(v)).not.toContain(v)
})

test('secrets.json: writes from two processes at once lose none', async () => {
  const home = await temp()
  const store = JSON.stringify(join(import.meta.dir, 'secrets.ts'))
  const one = (p: string) =>
    Bun.spawn(
      [
        process.execPath,
        '-e',
        `const { secretStore } = await import(${store}); const s = secretStore(${JSON.stringify(home)}); for (let i = 0; i < 30; i++) s.set({ name: '${p}' + i, value: 'v' })`,
      ],
      { stderr: 'inherit' },
    ).exited
  expect(await Promise.all([one('A'), one('B')])).toEqual([0, 0])
  expect(secretStore(home).list().length).toBe(60)
})

test('a broken secrets.json: no agent starts, with kind settings; settings.get says why; a fix starts it', async () => {
  const src = await repo()
  const h = await hostd()
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  const path = join(h.home, 'secrets.json')
  writeFileSync(path, '{', { mode: 0o600 })
  const e = await h.call('session.send', { session: s.id, text: 'x' }).catch((e: Error) => e)
  expect(isKind(e, 'settings')).toBe(true)
  expect(h.starts).toEqual([])
  expect((await h.call<SettingsView>('settings.get', { project: project.id })).warning).toContain(path)
  rmSync(path)
  await h.call('session.send', { session: s.id, text: 'x' })
  expect(h.starts.length).toBe(1)
})

test('vault.get of a secret indexed without its value: kind absent, never an empty value', async () => {
  const h = await hostd()
  const e = await h.call<{ id: string }>('vault.set', { kind: 'secret', name: 'V', value: 'v4lue' })
  expect(await h.call('vault.get', { id: e.id })).toEqual({ value: 'v4lue' })
  writeFileSync(join(h.home, 'vault', 'secrets.json'), '{}', { mode: 0o600 })
  expect(isKind(await h.call('vault.get', { id: e.id }).catch((x: Error) => x), 'absent')).toBe(true)
})

test("the vault's secrets.json that does not read: what it still holds is redacted from a chat's output", async () => {
  const src = await repo()
  const h = await hostd()
  await h.call('vault.set', { kind: 'secret', name: 'V', value: 'hunter2-vault' })
  writeFileSync(join(h.home, 'vault', 'secrets.json'), '{"V": {"value": "swordfish-later"}}', { mode: 0o600 })
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  await h.call('session.send', { session: s.id, text: 'swordfish-later and hunter2-vault' })
  await until(async () => JSON.stringify(await h.call('session.events', { session: s.id, since: 0 })).includes('echo:'))
  const text = JSON.stringify(await h.call('session.events', { session: s.id, since: 0 }))
  expect([text.includes('swordfish-later'), text.includes('hunter2-vault')]).toEqual([false, false])
})

test("a chat's own value of a name the vault holds too: both are redacted", async () => {
  const src = await repo()
  const h = await hostd()
  await h.call('vault.set', { kind: 'secret', name: 'V', value: 'hunter2-vault' })
  await h.call('secret.set', { name: 'V', value: 'hunter2-host' })
  await h.call('settings.setHost', { patch: { env: { X: '${secret:V}' } } })
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  await h.call('session.send', { session: s.id, text: 'hunter2-host and hunter2-vault' })
  await until(async () => JSON.stringify(await h.call('session.events', { session: s.id, since: 0 })).includes('echo:'))
  const text = JSON.stringify(await h.call('session.events', { session: s.id, since: 0 }))
  expect([text.includes('hunter2-host'), text.includes('hunter2-vault')]).toEqual([false, false])
})

test("a host's own secret acts over the shared one; either goes without the other; both are redacted", async () => {
  const h = await hostd()
  const X = async () => {
    const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
    const n = h.starts.length
    await h.call('session.send', { session: s.id, text: 'own-value-1234 and shared-value-5678' })
    await until(() => h.starts.length > n)
    await waitStatus(h, s.id, 'idle')
    const said = JSON.stringify(await h.call('session.events', { session: s.id, since: 0 }))
    return { env: h.starts.at(-1)!.env?.X, own: said.includes('own-value-1234'), shared: said.includes('shared-value') }
  }
  const project = await h.call<Project>('project.add', { path: await repo() })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const share = (values: Record<string, string | null>) => h.call('vault.secrets', { values })
  const list = async () =>
    (await h.call<{ name: string; from?: string }[]>('secret.list')).map((x) => `${x.name}:${x.from ?? 'own'}`)
  await h.call('settings.setHost', { patch: { env: { X: '${secret:V}' } } })
  await h.call('secret.set', { name: 'V', value: 'own-value-1234' })
  await share({ V: 'shared-value-5678', W: 'w-value-9999' })
  expect(statSync(join(h.home, 'secrets-shared.json')).mode & 0o777).toBe(0o600)
  expect(await list()).toEqual(['V:own', 'W:vault'])
  expect(await X()).toEqual({ env: 'own-value-1234', own: false, shared: false })
  await expect(h.call('secret.delete', { name: 'W' })).rejects.toThrow("the vault's")

  await h.call('secret.delete', { name: 'V' })
  expect(await list()).toEqual(['V:vault', 'W:vault'])
  expect(await X()).toMatchObject({ env: 'shared-value-5678', shared: false })

  await h.call('secret.set', { name: 'V', value: 'own-value-1234' })
  await expect(share({ V: 'x', DUCKDOCK_JIRA_TOKEN: 'y' })).rejects.toThrow("none of duckdock's")
  await expect(share({ DUCKDOCK_ANY: 'y' })).rejects.toThrow("none of duckdock's")
  expect(await list()).toEqual(['V:own', 'W:vault']) // refused whole
  await share({ W: null }) // whole: V is gone, W left as it is
  expect(await list()).toEqual(['V:own', 'W:vault'])
  expect(readFileSync(join(h.home, 'secrets-shared.json'), 'utf8')).toContain('w-value-9999')
  expect(await X()).toMatchObject({ env: 'own-value-1234', own: false })

  writeFileSync(join(h.home, 'secrets-shared.json'), '{"W": {"value": "w-val', { mode: 0o600 })
  await expect(share({ W: 'w2' })).rejects.toThrow('not valid JSON')
  const n = h.starts.length
  const no = await h.call('session.create', { workspace: ws.id, agent: 'claude' }).catch((e: Error) => e)
  expect([isKind(no, 'settings'), h.starts.length]).toEqual([true, n]) // none from the own layer alone
  expect((await h.call<SettingsView>('settings.get')).warning).toContain('secrets-shared.json')
})

test("an older build's row from the vault: no secret of the host's, over no shared one, still redacted", async () => {
  const home = await temp()
  writeFileSync(
    join(home, 'secrets.json'),
    JSON.stringify({
      OLD: { value: 'old-vault-value-1', updatedAt: 1, from: 'vault' },
      MINE: { value: 'my-value-12345', updatedAt: 1 },
    }),
    { mode: 0o600 },
  )
  const h = await hostd(fake, home)
  const names = async () => (await h.call<{ name: string }[]>('secret.list')).map((x) => x.name)
  expect(await names()).toEqual(['MINE'])
  const e = await h
    .call('project.add', { path: '/none/old-vault-value-1/my-value-12345' })
    .catch((x: Error) => x.message)
  expect(e).not.toContain('old-vault-value-1')
  await h.call('vault.secrets', { values: { OLD: 'new-vault-value-2' } })
  expect((await h.call<any>('vault.state', { secrets: ['OLD'], files: [] })).secrets.OLD.own).toBeUndefined()
  expect(await names()).toEqual(['MINE', 'OLD'])
})

test("a fork's agent switch: secrets redacted with today's values; permission default and trust gate as session.create", async () => {
  const sent: string[] = []
  const recording: AdapterFactory = async (o) => {
    const a = await fake(o)
    return { ...a, send: (t) => (sent.push(t), a.send(t)) }
  }
  const src = await repo()
  mkdirSync(join(src, '.duckdock'))
  writeFileSync(join(src, '.duckdock/settings.toml'), 'prompt = "repo prompt"\n[env]\nFOO = "repo"\n')
  const h = await hostd(recording)
  await h.call('settings.setHost', { patch: { agents: { codex: { defaultPermission: 'bypass' } } } })
  const project = await h.call<Project>('project.add', { path: src })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', {
    workspace: ws.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'use sk-handoff-secret-1 please',
  })
  const idle = (id: string) => waitStatus(h, id, 'idle')
  await idle(s.id)
  // Set after the message was stored: the log still holds the value, the context must not.
  await h.call('secret.set', { name: 'TOK', value: 'sk-handoff-secret-1' })
  await h.call('settings.setHost', { patch: { agents: { codex: { env: { T: '${secret:TOK}' } } } } })
  const fork = async (from: Session, agent: AgentKind) => {
    const last = (await h.call<Session[]>('session.list')).find((x) => x.id === from.id)!.lastSeq
    const f = await h.call<Session>('session.fork', { session: from.id, seq: last })
    return h.call<Session>('session.configure', { session: f.id, agent })
  }

  const n = await fork(s, 'codex')
  expect(n).toMatchObject({ agent: 'codex', permission: 'bypass', agentOpen: true })
  await h.call('session.send', { session: n.id, text: 'and sk-handoff-secret-1 again' })
  await idle(n.id)
  expect(h.starts.at(-1)).toMatchObject({ env: { T: 'sk-handoff-secret-1' }, permission: 'bypass' })
  expect(h.starts.at(-1)!.instructions).toBe(ins(WRITING)) // untrusted file: not applied
  expect(h.starts.at(-1)!.env!.FOO).toBeUndefined()
  const first = (await h.call<SessionEvent[]>('session.events', { session: n.id, since: 0 })).findLast(
    (e) => e.type === 'user',
  ) as any
  expect(first.text).toBe('and ${secret:TOK} again')
  const [context] = sent.at(-1)!.split("The human's instruction:")
  for (const t of [first.context, context!]) {
    expect(t).not.toContain('sk-handoff-secret-1')
    expect(t).toContain('HUMAN: use ${secret:TOK} please')
  }

  // unsafe project: the new agent defaults to ask, whatever its defaultPermission.
  await h.call('project.setTrust', { project: project.id, mode: 'unsafe' })
  const v = await fork(s, 'codex')
  expect(v.permission).toBe('ask')
  await h.call('session.send', { session: v.id, text: 'go' })
  expect(h.starts.at(-1)).toMatchObject({ permission: 'ask', env: { T: 'sk-handoff-secret-1' } })
  await h.call('project.setTrust', { project: project.id, mode: 'ask' })
  await h.trust(project.id)
  await h.call('session.interrupt', { session: v.id })
  await idle(v.id)
  const t = await fork(s, 'claude')
  await h.call('session.send', { session: t.id, text: 'go' })
  expect(h.starts.at(-1)).toMatchObject({ instructions: ins(`${WRITING}\n\nrepo prompt`), env: { FOO: 'repo' } })
  await idle(t.id)
})

test("every stored secret is redacted, not only the chat's own; an export redacts again with today's", async () => {
  const home = await temp()
  // The agent reads the store itself, as `cat ~/.duckdock/secrets.json` would.
  const nosy: AdapterFactory = async (o) => {
    const a = await fake(o)
    return {
      ...a,
      send: (t) =>
        t === 'cat'
          ? (o.emit({ type: 'assistant_text', text: readFileSync(join(home, 'secrets.json'), 'utf8') }),
            o.emit({ type: 'turn_complete' }))
          : a.send(t),
    }
  }
  const h = await hostd(nosy, home)
  const project = await h.call<Project>('project.add', { path: await repo() })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  const idle = () => waitStatus(h, s.id, 'idle')
  await h.call('session.send', { session: s.id, text: 'remember other-key-1234567' }) // stored before it was a secret
  await idle()
  const before = (await h.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).length
  await h.call('secret.set', { name: 'OTHER', value: 'other-key-1234567' }) // no chat's env uses it
  // Read back, the event stored before is redacted too.
  expect(JSON.stringify(await h.call('session.events', { session: s.id, since: 0 }))).not.toContain('other-key-1234567')
  await h.call('session.send', { session: s.id, text: 'cat' })
  await idle()
  const events = await h.call<SessionEvent[]>('session.events', { session: s.id, since: before })
  const said = events.findLast((e) => e.type === 'assistant_text')
  expect(said?.type === 'assistant_text' && said.text).toContain('"value":"${secret:OTHER}"')
  expect(JSON.stringify(events)).not.toContain('other-key-1234567')
  const r = await h.call('workspace.export', { id: ws.id })
  const chats = (await readBlob(h, r.chats.token)).toString('utf8')
  expect(chats).not.toContain('other-key-1234567')
  expect(chats).toContain('remember ${secret:OTHER}')
})

test('secrets reach the client redacted: an RPC error, an unknown method, a chat renamed to a title holding one (stored and broadcast)', async () => {
  const h = await twoSecrets()
  expect(await h.call('project.add', { path: `/nonexistent/${A}` }).catch((e: Error) => e.message)).toBe(
    'no such directory: /nonexistent/${secret:A}',
  )
  expect(await h.call(`no.such.${B}`).catch((e: Error) => e.message)).toBe('unknown method no.such.${secret:B}')
  const project = await h.call<Project>('project.add', { path: await repo() })
  const ws = await h.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const s = await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude' })
  expect((await h.call<Session>('session.rename', { session: s.id, title: `deploy  ${A}` })).title).toBe(
    'deploy ${secret:A}',
  )
  expect(JSON.stringify([h.notes, await h.call('session.list')])).not.toContain(A)
})

test("a settings error as it leaves hostd: redacted, the project's path relative, a sibling's left", async () => {
  const home = await temp()
  const db = openDb(home),
    id = asProjectId('p1')
  db.insertProject({ id, path: '/x/p', name: 'p', git: false, createdAt: 1 })
  const s = createSettings(db, home, () => {})
  s.secretSet({ name: 'K', value: 'probe_secret_577' })
  const e = new Error("/x/p/.duckdock/settings.toml: EACCES; /x/p2/y; in '/x/p': key probe_secret_577 (/x/p)")
  expect(s.errorText(id, e)).toBe(".duckdock/settings.toml: EACCES; /x/p2/y; in '.': key ${secret:K} (.)")
})

test('a tracker set up without its token on this host: left out, and settings.get says so', async () => {
  const home = await temp()
  const s = createSettings(openDb(home), home, () => {})
  s.syncTrackers({ trackers: { linear: {}, jira: { site: 'x.atlassian.net', email: 'a@b' } } })
  s.secretSet({ name: 'DUCKDOCK_JIRA_TOKEN', value: 'jira-token-1' })
  expect(Object.keys(s.trackers())).toEqual(['jira'])
  expect(s.get({}).warning).toBe('linear is set up, but this host has no DUCKDOCK_LINEAR_KEY: its tickets are off here')
})

test("a rotated secret: a chat's old value and the store's new one are both redacted", async () => {
  const home = await temp()
  const s = createSettings(openDb(home), home, () => {})
  s.secretSet({ name: 'KEY', value: 'new-secret-value-5678' })
  const chat = { KEY: 'old-secret-value-1234' } // what the chat's agent was started with
  expect(s.redact('old-secret-value-1234 new-secret-value-5678', chat)).toBe('${secret:KEY} ${secret:KEY}')
  expect(
    s
      .secretLines(chat)
      .map(([, v]) => v)
      .sort(),
  ).toEqual(['new-secret-value-5678', 'old-secret-value-1234'])
})

test("a repo env's secret a host lacks: its variable left out there, the chat starts, settings.get names it", async () => {
  const { a, b, pa, pb } = await repoHosts()
  const dock = { repos: { 'github.com/me/x': { env: { NPM_TOKEN: '${secret:NPM}', E: '${secret:}', FOO: 'bar' } } } }
  await a.call('secret.set', { name: 'NPM', value: 'n' })
  for (const [h, p] of [
    [a, pa],
    [b, pb],
  ] as const) {
    await h.call('settings.dock', { dock })
    await h.call('project.setTrust', { project: p.id, mode: 'trusted' })
  }
  expect((await b.call<SettingsView>('settings.get', { project: pb.id })).repoMissing).toEqual(['NPM'])
  expect((await a.call<SettingsView>('settings.get', { project: pa.id })).repoMissing).toBeUndefined()
  for (const [h, p, env] of [
    [b, pb, { FOO: 'bar' }],
    [a, pa, { FOO: 'bar', NPM_TOKEN: 'n' }],
  ] as const) {
    const ws = await h.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', name: 'a' })
    await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
    expect(settingsEnv(h.starts.at(-1)!)).toEqual(env)
  }
})

test("the env's layers, each over the one before: the chat's, a script's, gh's and an MCP server's", async () => {
  const names = ['SHARED', 'HOST', 'AGENT', 'REPO', 'FILE', 'LOCAL', 'CHAT']
  const from = (layer: string) => Object.fromEntries(names.slice(names.indexOf(layer)).map((n) => [n, layer]))
  const toml = Object.entries(from('FILE'))
    .map(([k, v]) => `${k} = "${v}"\n`)
    .join('')
  const src = await repo({
    '.duckdock/settings.toml': `[env]\n${toml}[scripts]\nsetup = "echo setup=$TOK"\n[scripts.run.show]\ncommand = "env > shown"\n`,
  })
  await git(src, ['remote', 'add', 'origin', 'https://github.com/me/x'])
  const h = await hostd()
  const p = await h.call<Project>('project.add', { path: src })
  await h.call('project.setTrust', { project: p.id, mode: 'trusted' })
  await h.call('secret.set', { name: 'TOK', value: 'token-value-1' })
  await h.call('settings.dock', {
    dock: { env: { ...from('SHARED'), TOK: '${secret:TOK}' }, repos: { 'github.com/me/x': { env: from('REPO') } } },
  })
  await h.call('settings.setHost', { patch: { env: from('HOST'), agents: { claude: { env: from('AGENT') } } } })
  await h.call('settings.setLocal', { project: p.id, patch: { env: from('LOCAL') } })
  const ws = await h.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', name: 'a' })
  await h.call('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi', env: from('CHAT') })
  expect(settingsEnv(h.starts.at(-1)!)).toEqual({
    ...Object.fromEntries(names.map((n) => [n, n])),
    TOK: 'token-value-1',
  })

  await h.call('script.run', { workspace: ws.id, name: 'show' })
  const shown = await until(() => {
    try {
      const x = readFileSync(join(ws.dir, 'shown'), 'utf8')
      return x.includes('CHAT=') ? x : null
    } catch {
      return null
    }
  }, 10_000)
  const script = Object.fromEntries(shown.split('\n').flatMap((l) => (l.includes('=') ? [l.split('=', 2)] : [])))
  expect(names.map((n) => script[n])).toEqual(['SHARED', 'HOST', 'HOST', 'REPO', 'FILE', 'LOCAL', 'LOCAL'])
  expect(script.TOK).toBe('token-value-1')
  const setup = await until(async () => {
    const x = await h.call<{ text: string }>('script.log', { workspace: ws.id, name: 'setup' })
    return x.text.includes('setup=') ? x.text : null
  }, 10_000)
  expect(setup).toContain('setup=\n') // setup gets no secrets
  // the host group's env (settings.group) takes dock.json's place, whole, under the host's
  await h.call('settings.group', { env: { SHARED: 'GROUP', HOST: 'GROUP' } })
  await h.call('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi', env: from('CHAT') })
  expect(settingsEnv(h.starts.at(-1)!)).toEqual(Object.fromEntries(names.map((n) => [n, n === 'SHARED' ? 'GROUP' : n])))

  // the same layers where no project is: gh, then an MCP server's own env on top
  const home = await temp()
  const st = createSettings(openDb(home), home, () => {})
  st.secretSet({ name: 'TOK', value: 'token-value-1' })
  st.setDock({ dock: { env: { ...from('SHARED'), TOK: '${secret:TOK}' } } })
  st.setHost({ patch: { env: from('HOST') } })
  expect([st.hostEnv().env.SHARED, st.hostEnv().env.HOST, st.hostEnv().env.TOK]).toEqual([
    'SHARED',
    'HOST',
    'token-value-1',
  ])
  const mcp = st.mcpEnv({ CHAT: 'own' })
  expect([mcp.env.SHARED, mcp.env.HOST, mcp.env.CHAT, mcp.env.TOK]).toEqual(['SHARED', 'HOST', 'own', 'token-value-1'])
  expect(Object.values(mcp.secrets)).toContain('token-value-1')
  st.setGroup({ mcp: { srv: { command: 'srv', repos: [] } } })
  expect([st.hostEnv().env.SHARED, st.hostEnv().env.HOST, Object.keys(st.mcp().all)]).toEqual([
    undefined,
    'HOST',
    ['srv'],
  ])
})

test("a shared variable's secret a host lacks: left out, the chat starts, settings.get names it; a host variable's fails the start", async () => {
  const h = await hostd()
  const p = await h.call<Project>('project.add', { path: await repo() })
  const ws = await h.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  await h.call('settings.dock', { dock: { env: { A: '${secret:GONE}', B: 'b' } } })
  await h.call<Session>('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })
  expect(settingsEnv(h.starts.at(-1)!)).toEqual({ B: 'b' })
  const host = await h.call<SettingsView>('settings.get')
  expect([host.sharedMissing, host.effective.env]).toEqual([['GONE'], { B: 'b' }])
  expect((await h.call<SettingsView>('settings.get', { project: p.id })).sharedMissing).toEqual(['GONE'])
  await h.call('settings.setHost', { patch: { env: { A: '${secret:GONE}' } } })
  await expect(h.call('session.create', { workspace: ws.id, agent: 'claude', prompt: 'hi' })).rejects.toThrow(
    'missing secret GONE',
  )
})

test('dock.env refuses the names that run code or move an agent home; a dock.json with one is sent to no host', async () => {
  const h = await hostd()
  await h.call('settings.dock', { dock: { env: { KEEP: 'x' } } })
  const homes = AGENTS.map((a) => AGENT_TRAITS[a].homeEnv)
  for (const n of ['PATH', 'NODE_OPTIONS', 'LD_PRELOAD', ...homes]) {
    await expect(h.call('settings.dock', { dock: { env: { [n]: 'x' } } })).rejects.toThrow(
      `dock.env.${n} ${ENV_ONLY_HOST}`,
    )
    const file = join(h.home, 'dock.json')
    writeFileSync(file, JSON.stringify({ env: { [n]: 'x' }, branchPrefix: 'me/' }))
    expect(readDock(file, false, () => {})).toBeUndefined()
  }
  expect((await h.call<SettingsView>('settings.get')).app?.env).toEqual({ KEEP: 'x' })
})

test('a member deletes its copy of a shared secret only while its hub does not answer; the hub sends it again', async () => {
  const path = (await start(await temp())).path
  const join_ = { hub: 'h', epoch: 1, key: 'ssh-ed25519 AAAAtest duckdock-hub' }
  const hub = await client(path)
  await hub.call('hub.join', join_)
  await hub.call('vault.secrets', { values: { S: 'shared-value-1234' } })
  const app = await client(path)
  const list = async () => (await app.call<{ name: string; from?: string }[]>('secret.list')).map((x) => x.name)
  // the hub answers: the copy is the source's to change
  await expect(app.call('secret.delete', { name: 'S' })).rejects.toThrow("the vault's")
  hub.close()
  await until(() =>
    app.call('secret.delete', { name: 'S' }).then(
      () => true,
      () => false,
    ),
  )
  expect(await list()).toEqual([])
  const back = await client(path)
  await back.call('hub.join', join_)
  await back.call('vault.secrets', { values: { S: 'shared-value-1234' } })
  expect(await list()).toEqual(['S'])
  await expect(app.call('secret.delete', { name: 'S' })).rejects.toThrow("the vault's")
})

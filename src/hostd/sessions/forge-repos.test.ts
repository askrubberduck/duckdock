import { afterAll, afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { cloneAs, tokenLogin } from '../../forges/rest.ts'
import { git } from '../../node/git.ts'
import type { ForgeKind, Project, Result } from '../../protocol.ts'
import { cleanup, client, repo, start, temp } from '../hostd-harness.ts'

afterEach(cleanup)

// The forges by token, each on one fake API: answers by "<METHOD> <path>", else 404 as each says a missing one.
let answers: Record<string, unknown> = {}
const calls: string[] = []
const api = Bun.serve({
  port: 0,
  async fetch(req) {
    const u = new URL(req.url),
      call = `${req.method} ${u.pathname}`,
      body = await req.text()
    calls.push(body ? `${call} ${body}` : call)
    return call in answers ? Response.json(answers[call]) : Response.json({ message: 'not found' }, { status: 404 })
  },
})
afterAll(() => void api.stop(true))

const TOK = 'tok-s3cr3t-9142'
const cases: {
  kind: ForgeKind
  env: Record<string, string>
  answers: Record<string, unknown>
  owners: string[]
  repos: [name: string, source: string, isPrivate: boolean][]
  git: string // its clone URLs' base
  path: (name: string) => string // a repository's path under it
  ssh: string // one that only its https URL reaches
  made: [call: string, url: string]
}[] = [
  {
    kind: 'azure',
    env: { AZURE_DEVOPS_EXT_PAT: '${secret:T}', AZURE_DEVOPS_ORG: 'org', AZURE_DEVOPS_API: api.url.origin },
    answers: {
      'GET /org/_apis/projects': { value: [{ name: 'my proj' }, { name: 'a' }] },
      'GET /org/a/_apis/git/repositories': { value: [] },
      'GET /org/my%20proj/_apis/git/repositories': {
        value: [
          { name: 'app', project: { visibility: 'private' } },
          { name: 'old', isDisabled: true },
        ],
      },
      'GET /org/_apis/projects/my%20proj': { visibility: 'private' },
      'POST /org/my%20proj/_apis/git/repositories': { name: 'new' },
    },
    owners: ['org/a', 'org/my proj'],
    repos: [['org/my proj/app', 'https://dev.azure.com/org/my%20proj/_git/app', true]],
    git: 'https://dev.azure.com/',
    path: (n) => `org/my%20proj/_git/${n}`,
    ssh: 'git@ssh.dev.azure.com:v3/org/my%20proj/app',
    made: ['POST /org/my%20proj/_apis/git/repositories {"name":"new"}', 'https://dev.azure.com/org/my%20proj/_git/new'],
  },
  {
    kind: 'sourcecraft',
    env: { SOURCECRAFT_TOKEN: '${secret:T}', SOURCECRAFT_API: api.url.origin },
    answers: {
      'GET /me/orgs': { organizations: [{ slug: 'ws' }] },
      'GET /orgs/ws/repos': { repositories: [{ slug: 'app', visibility: 'public' }] },
      'POST /orgs/ws/repos': { slug: 'new', web_url: 'https://sourcecraft.dev/ws/new' },
    },
    owners: ['ws'],
    repos: [['ws/app', 'https://git.sourcecraft.dev/ws/app.git', false]],
    git: 'https://git.sourcecraft.dev/',
    path: (n) => `ws/${n}.git`,
    ssh: 'ssh://git@ssh.sourcecraft.dev/ws/app.git',
    made: ['POST /orgs/ws/repos {"slug":"new","visibility":"private"}', 'https://sourcecraft.dev/ws/new'],
  },
  {
    kind: 'bitbucket',
    env: { BITBUCKET_TOKEN: '${secret:T}', BITBUCKET_EMAIL: 'me@x.io', BITBUCKET_API: api.url.origin },
    answers: {
      'GET /user/workspaces': { values: [{ workspace: { slug: 'ws' } }] },
      'GET /repositories/ws': { values: [{ full_name: 'ws/app', is_private: true }] },
      'POST /repositories/ws/new': { full_name: 'ws/new' },
    },
    owners: ['ws'],
    repos: [['ws/app', 'https://bitbucket.org/ws/app.git', true]],
    git: 'https://bitbucket.org/',
    path: (n) => `ws/${n}.git`,
    ssh: 'git@bitbucket.org:ws/app.git',
    made: ['POST /repositories/ws/new {"scm":"git","is_private":true}', 'https://bitbucket.org/ws/new'],
  },
]

test.each(cases)(
  '$kind: its owners and repositories listed, one cloned by the token, a private one made',
  async (x) => {
    answers = x.answers
    calls.length = 0
    // git's URLs of the forge go to a folder of this machine
    const home = await temp(),
      remotes = `${await temp()}/`,
      cfg = join(home, 'gitconfig')
    writeFileSync(cfg, `[user]\n\tname = t\n\temail = t@t\n[url "${remotes}"]\n\tinsteadOf = ${x.git}\n`)
    const app = join(remotes, x.path('app')),
      made = join(remotes, x.path('new'))
    mkdirSync(dirname(app), { recursive: true })
    await git(remotes, ['clone', '-q', '--bare', await repo(), app])
    await git(remotes, ['init', '-q', '--bare', made])
    const c = await client((await start(home)).path),
      dir = await temp()
    const env = { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1', GIT_SSH_COMMAND: 'false' }
    await c.call('settings.setHost', { patch: { env } })
    const none = await c.call('forge.repos', { forge: x.kind }).catch((e: Error) => e)
    expect(none).toMatchObject({ kind: 'forge', message: expect.stringContaining(`set ${Object.keys(x.env)[0]}`) })

    await c.call('secret.set', { name: 'T', value: TOK })
    await c.call('settings.setHost', { patch: { env: { ...env, ...x.env } } })
    const owner = x.owners.at(-1)!
    const l = await c.call<Result<'forge.repos'>>('forge.repos', { forge: x.kind, owner })
    expect(l.owners).toEqual(x.owners)
    expect(l.repos.map((r) => [r.name, r.source, r.private])).toEqual(x.repos)

    // ssh has no key here: its port clones over https
    const p = await c.call<Project>('project.clone', { url: x.ssh, path: join(dir, 'app') })
    expect(p).toMatchObject({ git: true, origin: `${x.git}${x.path('app')}` })
    // a longer path is no repository of it, never the one its start names
    const deep = { url: x.ssh.replace(/app(\.git)?$/, 'app/other'), path: join(dir, 'deep') }
    const no = await c.call('project.clone', deep).catch((e: Error) => e)
    expect(no).toMatchObject({ message: expect.stringContaining('the project has no') })

    const r = await c.call<Result<'project.create'>>('project.create', {
      name: 'new',
      parent: dir,
      forge: { kind: x.kind, owner },
    })
    expect(r.repo).toEqual({ url: x.made[1] })
    expect(calls).toContain(x.made[0])
    expect(await git(made, ['log', '-1', '--format=%s', 'main'])).toContain('chore: init')
    c.close()
  },
)

test('a public Azure project takes no repository: it would be public too', async () => {
  answers = { 'GET /org/_apis/projects/open': { visibility: 'public' } }
  calls.length = 0
  const c = await client((await start(await temp())).path),
    dir = await temp()
  const env = { AZURE_DEVOPS_EXT_PAT: 'x', AZURE_DEVOPS_API: api.url.origin }
  await c.call('settings.setHost', { patch: { env } })
  const r = await c.call<Result<'project.create'>>('project.create', {
    name: 'new',
    parent: dir,
    forge: { kind: 'azure', owner: 'org/open' },
  })
  expect(r.repo).toEqual({ error: expect.stringContaining('is public') })
  expect(existsSync(join(dir, 'new'))).toBe(true)
  expect(calls.some((x) => x.startsWith('POST'))).toBe(false)
  c.close()
})

test("git takes the token from its helper for its own host alone, never from the clone's arguments", async () => {
  const auths: (string | null)[] = []
  const ask = () => new Response('', { status: 401, headers: { 'www-authenticate': 'Basic realm="x"' } })
  const other = Bun.serve({ port: 0, fetch: (req) => (auths.push(req.headers.get('authorization')), ask()) })
  const own = Bun.serve({
    port: 0,
    fetch(req) {
      const a = req.headers.get('authorization')
      auths.push(a)
      return a
        ? Response.redirect(`${other.url.origin}${new URL(req.url).pathname}?service=git-upload-pack`, 302)
        : ask()
    },
  })
  try {
    const url = `${own.url.origin}/ws/app.git`,
      login = tokenLogin(url, TOK)
    expect(login.args.join(' ')).not.toContain(TOK)
    await expect(cloneAs({}, login, url, join(await temp(), 'app'))).rejects.toThrow('git clone')
    expect(auths[0]).toBeNull()
    expect(auths[1]).toBe(`Basic ${Buffer.from(`x-token-auth:${TOK}`).toString('base64')}`)
    expect(auths.slice(2).every((a) => a === null)).toBe(true)
  } finally {
    void own.stop(true)
    void other.stop(true)
  }
})

// The folders that a machine opens to the sync (folders/host.ts), over a real hostd: the list and its checks, the install
// of the agent from a release of the test's own, and the agent in its sandbox. The agent is a small program that tries
// what its stdin says, as a hostile center would have it do.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import { limits } from '../../node/limits.ts'
import type { LibraryState, Result } from '../../protocol.ts'
import { asGroupId } from '../../protocol/ids.ts'
import { alive, ownHome, setEnv } from '../../test-hostd.ts'
import { cleanup, client, realTemp, sha256, start, until } from '../hostd-harness.ts'
import { mutagenRelease } from './mutagen-files.ts'

const GROUP = asGroupId('00000000-0000-4000-8000-000000000001')
// One line in, "<letter> <argument>", one line out: ok, or the error.
const AGENT = `#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <spawn.h>
#include <arpa/inet.h>
#include <sys/socket.h>
#include <sys/un.h>
#ifdef __APPLE__
#include <libproc.h>
#include <sys/sysctl.h>
#endif
int main(void) {
  static char l[4096];
  while (fgets(l, sizeof l, stdin)) {
    l[strcspn(l, "\\n")] = 0;
    char *a = l + 2, *b = strchr(a, '\\t'), c;
    int r = -1, s;
    if (b) *b++ = 0;
    errno = 0;
    if (*l == 'i') { printf("%d %s\\n", getpid(), getenv("HOME")); fflush(stdout); continue; }
    if (*l == 'r') { r = open(a, O_RDONLY); if (r >= 0 && read(r, &c, 1) < 0 && errno != EISDIR) r = -1; }
    if (*l == 'w') r = open(a, O_CREAT | O_WRONLY, 0600);
    if (*l == 'd') r = unlink(a);
    if (*l == 'l') r = link(a, b);
    if (*l == 'u') {
      struct sockaddr_un u = { .sun_family = AF_UNIX };
      strncpy(u.sun_path, a, sizeof u.sun_path - 1);
      s = socket(AF_UNIX, SOCK_STREAM, 0);
      r = s < 0 ? -1 : connect(s, (void *)&u, sizeof u);
    }
    if (*l == 't') {
      struct sockaddr_in i = { .sin_family = AF_INET, .sin_port = htons(atoi(a)), .sin_addr = { inet_addr("127.0.0.1") } };
      s = socket(AF_INET, SOCK_STREAM, 0);
      r = s < 0 ? -1 : connect(s, (void *)&i, sizeof i);
    }
    if (*l == 'x') { pid_t p; char *v[] = { a, "-c", ":", 0 }; r = posix_spawn(&p, a, 0, 0, v, 0); if (r) { errno = r; r = -1; } }
#ifdef __APPLE__
    if (*l == 'e') { // a process's arguments and environment
      static char e[1 << 20];
      int m[] = { CTL_KERN, KERN_PROCARGS2, atoi(a) };
      size_t n = sizeof e;
      r = sysctl(m, 3, e, &n, 0, 0);
    }
    if (*l == 'p') { int m[] = { CTL_KERN, KERN_PROC, KERN_PROC_ALL, 0 }; size_t n = 0; r = sysctl(m, 4, 0, &n, 0, 0); }
    if (*l == 'q') { struct proc_bsdinfo i; r = proc_pidinfo(atoi(a), PROC_PIDTBSDINFO, 0, &i, sizeof i) > 0 ? 0 : -1; }
#endif
    printf("%s\\n", r < 0 ? strerror(errno) : "ok");
    fflush(stdout);
  }
}
`
const was = { HOME: process.env.HOME, url: mutagenRelease.url, sha256: { ...mutagenRelease.sha256 } },
  wasRetry = limits.mutagenRetryMs
let release: ReturnType<typeof Bun.serve>,
  asks = 0,
  served: Promise<void> | undefined, // the release waits for it
  user: string, // this user's home
  home: string // duckdock's

beforeAll(async () => {
  const d = await realTemp()
  const run = (...argv: string[]) => expect(Bun.spawnSync(argv, { cwd: d }).exitCode).toBe(0)
  writeFileSync(join(d, 'agent.c'), AGENT)
  const platform = `${process.platform}_${process.arch === 'x64' ? 'amd64' : process.arch}`
  run('cc', '-o', platform, 'agent.c')
  writeFileSync(join(d, 'mutagen'), '')
  run('tar', '-czf', 'mutagen-agents.tar.gz', platform)
  run('tar', '-czf', 'release.tar.gz', 'mutagen', 'mutagen-agents.tar.gz')
  const bytes = readFileSync(join(d, 'release.tar.gz'))
  release = Bun.serve({ port: 0, fetch: async () => (asks++, await served, new Response(bytes)) })
  mutagenRelease.url = release.url.href
  for (const k in mutagenRelease.sha256) mutagenRelease.sha256[k] = sha256(bytes)
})
beforeEach(async () => {
  asks = 0
  served = undefined
  user = await realTemp()
  home = ownHome(join(user, 'dd'))
  setEnv('HOME', user)
})
afterEach(async () => {
  limits.mutagenRetryMs = wasRetry
  await cleanup()
})
afterAll(async () => {
  setEnv('HOME', was.HOME)
  Object.assign(mutagenRelease, { url: was.url, sha256: was.sha256 })
  await release.stop(true)
})

// A hostd, its human's client, and its folders.
async function machine() {
  const s = await start(home),
    c = await client(s.path),
    { id } = await c.call<LibraryState>('library.state')
  const allow = (folder: string, path: string | null) => c.call('folders.allow', { group: GROUP, folder, path })
  const list = async () => (await c.call<Result<'folders.allowed'>>('folders.allowed')).folders
  const errorOf = async (folder: string) => (await list()).find((f) => f.folder === folder)?.error
  // The center's stream to a folder: ask sends the agent one line and gives its answer.
  const openingOf = async (folder: string) => (await list()).find((f) => f.folder === folder)?.id ?? 'none'
  async function pipe(folder: string, opening?: string) {
    opening ??= await openingOf(folder)
    let got = '',
      closed = false
    const sock = await Bun.connect({
      unix: s.path,
      socket: { data: (_, b) => void (got += b.toString()), close: () => void (closed = true) },
    })
    const ask = async (line: string) => {
      got = ''
      sock.write(`${line}\n`)
      await until(() => got.endsWith('\n') || closed, 10_000, `an answer to ${line}`)
      return got.trimEnd()
    }
    const r = JSON.parse(
      await ask(
        JSON.stringify({ id: 1, method: 'folders.pipe', params: { machine: id, group: GROUP, folder, opening } }),
      ),
    )
    if (r.error) throw new Error(r.error.message)
    const [, pid, root] = /^(\d+) (.*)$/.exec(await ask('i '))!
    return { ask, pid: Number(pid), root, closed: () => closed }
  }
  const installed = () =>
    until(async () => (await list()).every((f) => !f.error && !f.installing), 10_000, 'the install')
  return { s, c, id, allow, list, errorOf, openingOf, pipe, installed }
}

test('a folder opens at its real path alone: never over a link to a closed place, duckdock or another open folder', async () => {
  const m = await machine()
  for (const d of ['.ssh', 'code/src/in', 'out']) mkdirSync(join(user, d), { recursive: true })
  writeFileSync(join(user, 'file'), '')
  for (const [link, to] of [
    ['keys', '.ssh'],
    ['all', '.'],
    ['duck', 'dd'],
    ['same', 'code/src'],
    ['sys', '/etc'],
    ['lost', '/Volumes/none'],
  ] as const)
    symlinkSync(to, join(user, link))
  await m.allow('src', '~/code/src')
  for (const [path, why] of [
    ['~/keys', 'is ~/.ssh on this machine'],
    ['~/keys/new', 'is ~/.ssh/new on this machine'],
    ['~/all', 'is ~ on this machine'],
    ['~/sys', 'may not sync'],
    ['~/dd', "meets duckdock's own folder"],
    ['~/duck/new', "meets duckdock's own folder"],
    ['~/same', 'meets the folder src'],
    ['~/same/in', 'meets the folder src'],
    ['~/code', 'meets the folder src'],
    ['~/file', 'is not a folder'],
    ['~/lost/new', 'ENOENT'], // mkdir makes nothing through a link that leads nowhere
    ['~/.ssh', 'must be a folder under ~'],
    ['/Volumes/none/new', 'the folder /Volumes/none is not on this machine'],
  ] as const)
    await expect(m.allow('x', path)).rejects.toThrow(why)
  expect(readdirSync(join(user, '.ssh'))).toEqual([])
  expect(existsSync('/Volumes/none')).toBe(false)
  expect((await m.list()).map(({ folder, path }) => ({ folder, path }))).toEqual([
    { folder: 'src', path: '~/code/src' },
  ])

  // Kept over a restart, where a link may lead elsewhere by now.
  await m.installed()
  expect((await m.pipe('src')).root).toBe(join(user, 'code/src'))
  renameSync(join(user, 'code/src'), join(user, 'code/was'))
  symlinkSync('../.ssh', join(user, 'code/src'))
  await m.s.stop()
  const n = await machine()
  expect(await n.errorOf('src')).toContain('is ~/.ssh on this machine')
  await expect(n.pipe('src')).rejects.toThrow('is ~/.ssh on this machine')
  await expect(n.pipe('other')).rejects.toThrow('the folder other is not open on this machine')
}, 30_000)

test('a folder is made once: one that vanished is an error, until the human opens it anew', async () => {
  const m = await machine()
  await m.allow('src', '~/a/b/src')
  await m.installed()
  writeFileSync(join(user, 'a/b/src/f'), '')
  rmSync(join(user, 'a'), { recursive: true })
  const why = 'the folder ~/a/b/src is not on this machine'
  if (process.platform === 'darwin')
    // the same place on its disk, written anew
    await expect(m.allow('src', '~/A/b/SRC')).rejects.toThrow('is not on this machine')
  expect(await m.errorOf('src')).toBe(why)
  await expect(m.pipe('src')).rejects.toThrow(why)
  await expect(m.allow('src', '~/a/b/src')).rejects.toThrow(why) // a client that says it again
  expect(existsSync(join(user, 'a'))).toBe(false)
  await m.allow('src', null)
  expect(await m.list()).toEqual([])
  await m.allow('src', '~/a/b/src')
  expect(readdirSync(join(user, 'a/b/src'))).toEqual([])
}, 30_000)

test('a folder has one agent, which ends as a newer one starts, and as its folder moves or closes', async () => {
  const m = await machine()
  await m.allow('src', '~/src')
  await m.allow('notes', '~/notes')
  await m.installed()
  const ended = (p: Awaited<ReturnType<typeof m.pipe>>) =>
    until(() => !alive(p.pid) && p.closed(), 10_000, 'the agent and its stream to end')
  const notes = await m.pipe('notes'),
    a = await m.pipe('src'),
    b = await m.pipe('src')
  await ended(a)
  const first = await m.openingOf('src')
  await m.allow('src', join(user, 'src').replace(user, '~')) // the same: it goes on
  expect(await m.openingOf('src')).toBe(first)
  expect(await b.ask(`w ${user}/src/f`)).toBe('ok')
  await m.allow('src', '~/moved')
  await ended(b)
  // a center with the history of the first one is refused, and ends no agent of the new one
  const moved = await m.pipe('src')
  await expect(m.pipe('src', first)).rejects.toThrow('was opened anew')
  expect(await moved.ask(`w ${user}/moved/f`)).toBe('ok')
  const c = await m.pipe('src')
  expect(c.root).toBe(join(user, 'moved'))
  await m.allow('src', null)
  await ended(c)
  await expect(m.pipe('src')).rejects.toThrow('is not open on this machine')
  expect(readdirSync(join(home, 'folders'))).toHaveLength(1) // the other's data alone
  expect(existsSync(join(user, 'moved'))).toBe(true)
  expect(await notes.ask(`w ${user}/notes/f`)).toBe('ok')

  // A client that asks twice on one connection, or goes while its call waits, leaves no agent.
  await m.allow('src', '~/src')
  const opening = { src: await m.openingOf('src'), notes: await m.openingOf('notes') }
  const two = (['src', 'notes'] as const).map((folder) =>
    JSON.stringify({
      id: 1,
      method: 'folders.pipe',
      params: { machine: m.id, group: GROUP, folder, opening: opening[folder] },
    }),
  )
  for (const lines of [two, [two[1], two[1]], [two[1], 'x']]) {
    const before = await m.pipe('notes') // each call waits for its end
    let closed = false
    const s = await Bun.connect({ unix: m.s.path, socket: { data() {}, close: () => void (closed = true) } })
    s.write(lines.join('\n') + (lines[1] === 'x' ? '' : '\n'))
    await until(() => closed, 10_000, 'the connection to be dropped')
    await ended(before)
  }
  const idle = () => !Bun.spawnSync(['pgrep', '-f', `^${home}/mutagen/.*synchronizer`]).stdout.length
  await until(idle, 10_000, 'every agent to end')
  await m.allow('src', null)

  // A link that leads elsewhere by now frees its old place only once the agent there is gone.
  mkdirSync(join(user, 'x'))
  mkdirSync(join(user, 'y'))
  symlinkSync('x', join(user, 'link'))
  await m.allow('src', '~/link')
  const d = await m.pipe('src')
  rmSync(join(user, 'link'))
  symlinkSync('y', join(user, 'link'))
  await expect(m.allow('late', '~/x')).rejects.toThrow('meets the folder src')
  expect(await m.errorOf('src')).toBe('~/link leads to another place now: allow it again')
  const before = await m.openingOf('src')
  await expect(m.pipe('src')).rejects.toThrow('leads to another place now')
  await m.allow('src', '~/link') // its place now
  expect(await m.openingOf('src')).not.toBe(before)
  expect(alive(d.pid)).toBe(false)
  await m.allow('late', '~/x')
  // Each newer agent waits for the one before it, also as several come at one time.
  const many = await Promise.allSettled([1, 2, 3].map(() => m.pipe('late'))),
    pids = many.flatMap((r) => (r.status === 'fulfilled' ? [r.value.pid] : []))
  await until(() => pids.filter(alive).length === 1, 10_000, 'one agent')
}, 30_000)

test("on a hub's member only its hub opens a folder", async () => {
  const m = await machine(),
    hub = await client(m.s.path),
    p = { group: GROUP, folder: 'src', path: '~/src' }
  await hub.call('hub.join', { hub: 'hub', epoch: 1, key: 'ssh-ed25519 AAAAtest duckdock-hub' })
  await expect(m.allow('src', '~/src')).rejects.toMatchObject({ kind: 'hub' })
  await hub.call('folders.allow', p)
  expect(await m.list()).toMatchObject([p])
})

test('an install that fails says why, waits before it tries again, and leaves nothing half there', async () => {
  limits.mutagenRetryMs = 1000
  const good = { ...mutagenRelease.sha256 },
    said = spyOn(console, 'error').mockImplementation(() => {})
  for (const k in good) mutagenRelease.sha256[k] = '0'.repeat(64)
  try {
    const { promise, resolve } = Promise.withResolvers<void>()
    served = promise
    const m = await machine()
    await m.allow('src', '~/src')
    const [first] = await m.list()
    expect(first).toMatchObject({ folder: 'src', installing: true })
    expect(first).not.toHaveProperty('error')
    await expect(m.pipe('src')).rejects.toThrow('install')
    resolve()
    await until(async () => (await m.errorOf('src'))?.includes("sha256 is not the release's"), 10_000, 'the failure')
    for (let i = 0; i < 20; i++) await m.list()
    expect(asks).toBe(1)
    expect(existsSync(join(home, 'mutagen'))).toBe(false)
    Object.assign(mutagenRelease.sha256, good)
    await m.installed()
    expect(asks).toBe(2)
    expect(readdirSync(join(home, 'tmp')).filter((f) => f.startsWith('mutagen-'))).toEqual([])
    await m.pipe('src')
    const dir = join(home, 'mutagen', readdirSync(join(home, 'mutagen'))[0]!)
    rmSync(join(dir, 'mutagen-agent')) // a file lost later comes back
    await m.installed()
    expect(readdirSync(dir).sort()).toEqual(['mutagen', 'mutagen-agent', 'mutagen-agents.tar.gz'])
  } finally {
    Object.assign(mutagenRelease.sha256, good)
    said.mockRestore()
  }
}, 30_000)

test.skipIf(!existsSync('/usr/bin/sandbox-exec'))(
  'a hostile agent gets its one folder and nothing else of this Mac',
  async () => {
    const m = await machine(),
      name = `it's "a" \\b (é) $HOME;`,
      root = join(user, name)
    mkdirSync(join(user, '.ssh'))
    mkdirSync(join(user, 'other'))
    writeFileSync(join(user, '.ssh/id'), 'key')
    writeFileSync(join(user, 'other/f'), 'x')
    await m.allow('src', `~/${name}`)
    await m.allow('notes', '~/notes')
    await m.installed()
    await m.pipe('notes')
    symlinkSync('../other', join(root, 'link'))
    writeFileSync(join(root, 'f'), 'x')
    const bin = join(home, 'mutagen', readdirSync(join(home, 'mutagen'))[0]!, 'mutagen-agent')
    const p = await m.pipe('src')
    expect(p.root).toBe(root)
    const free = ['r f', 'w new', 'l f\thard', 'd new'].map((l) =>
      l.replace(/(^. |\t)/g, `$1${root.replaceAll('$', '$$$$')}/`),
    )
    for (const l of free) expect([l, await p.ask(l)]).toEqual([l, 'ok'])
    const closed = [
      `r ${user}/.ssh/id`,
      `r ${user}/other/f`,
      `r ${root}/link/f`,
      `r ${root}/../other/f`,
      `r ${user}`,
      `r ${home}/state.db`,
      `r ${home}/folders`,
      'r /etc/passwd',
      'r /Users',
      `w ${user}/new`,
      `w ${root}/link/new`,
      `w ${bin}`,
      `l ${user}/.ssh/id\t${root}/id`,
      `l ${root}/f\t${user}/other/out`,
      `d ${user}/other/f`,
      `u ${m.s.path}`,
      `t ${release.port}`,
      'x /bin/sh',
      `e ${process.pid}`,
      `q ${process.pid}`,
      'p ',
    ]
    for (const l of closed) expect([l, await p.ask(l)]).toEqual([l, 'Operation not permitted'])
    // The same tries without the sandbox work: it is what stopped them.
    const q = Bun.spawn([bin], { stdin: new Blob([closed.join('\n') + '\n']), stdout: 'pipe' })
    const out = (await new Response(q.stdout).text()).trimEnd().split('\n')
    expect(closed.filter((_, i) => out[i] !== 'ok')).toEqual([])
  },
  30_000,
)

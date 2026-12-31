// The pool's two rules: what counts as heavy, and where it runs.
import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { heavyEnv } from '../../adapters/agent-mcp.ts'
import { setNow } from '../../mcp/heavy-had.ts'
import { choosePlace, noPlace, type PoolRoom } from '../../protocol.ts'
import { heavyClass } from './class.ts'
import { failsHere, needOf, type Row, spotsOf } from './log.ts'
import { makeShim } from './shim.ts'

// The break: a command with effects outside the project, or one that never ends, runs on another host or twice.
test('only a known test, check or build is heavy', () => {
  const scripts = {
    'test:unit': 'sh scripts/test.sh',
    typecheck: 'tsc --noEmit',
    all: 'oxlint src && vitest run',
    mixed: 'oxlint src && node x.js',
    build: 'vite build',
    'build:site': 'vite build && rsync -a dist host:',
    'test:watch': 'vitest',
    'check:db': 'prisma migrate dev',
    dev: 'vite',
    'lint:fix': 'eslint .',
    lint: 'eslint --fix .',
    types: 'tsc --emitDeclarationOnly',
    unit: 'vitest run --coverage',
    'test:e2e': 'vitest run e2e',
    'test:gen': 'codegen && vitest run',
    'check:all': 'oxfmt && oxlint',
    'check:ci': 'oxfmt --check src 2>&1 && oxlint',
    'pretest:e2e': 'vite build',
  }
  const want = {
    test: [
      ...['bun test a.test.ts', 'bun run test:unit', 'npm run all', 'cargo test', 'go test ./...', 'uv run pytest -q'],
      ...['pytest -W error', 'node --import tsx --test a.test.ts'],
    ],
    check: [
      ...['bun run typecheck', 'npx tsc --noEmit', 'pnpm typecheck', 'npm run check:ci', 'pnpm exec eslint .'],
      'ruff check',
    ],
    build: [
      ...['npm run build', 'tsc', 'cargo build', 'npm run types', 'npm run unit', 'npm run test:e2e'],
      ...['pytest --junitxml=a.xml', 'node --test --test-reporter-destination=a.xml'],
    ],
    null: [
      ...['bun run dev', 'bun run test:watch', 'npm run check:db', 'npm run build:site', 'npm run mixed', 'npm test'],
      ...['bun test --watch', 'npm ci', 'pnpm install', 'npm publish', 'cargo run', 'gradle test deploy', 'vitest'],
      ...['npm run test:gen', 'npm run check:all', 'npm run lint:fix', 'npm run lint', 'npx eslint --fix .'],
      ...['bun test -u', 'biome check --write .', 'node a.js --test', 'node --test --test-update-snapshots'],
    ],
  }
  for (const [cls, lines] of Object.entries(want))
    for (const l of lines) {
      const [name, ...args] = l.split(' ')
      expect(String(heavyClass(name!, args, scripts)), l).toBe(cls)
    }
})

// The break: a program that works on this host alone, or that changes the workspace, goes to another host.
test('a program goes to another host only if that ends first and does the same', () => {
  const NOW = 1e12,
    row = (host: string, sec: number, code = 0, more: Partial<Row> = {}): Row => ({
      ...{ host, session: 's', ms: sec * 1000, code, crowd: 1, changed: host ? null : 0, at: NOW },
      ...{ cores: null, memory: null, beside: 0 },
      ...more,
    })
  const a = { machine: 'a' },
    b = { machine: 'b' }
  const week = { at: NOW - 8 * 24 * 3_600_000 }
  const cases: [string, Row[], number, string][] = [
    ['never ran here', [], 4, ''],
    ['a free host is quicker', [row('', 60)], 1, ''],
    ['a crowded one is not', [row('', 60)], 3, 'ab'],
    ['too short to gain', [row('', 5)], 4, ''],
    ['it changes files', [row('', 60, 0, { changed: 1 })], 3, ''],
    ['nobody looked at the files', [row('', 60, 0, { changed: null })], 3, ''],
    ['a is quicker than b', [row('a', 40), row('b', 50), row('', 60)], 2, 'ab'],
    ['b is slow', [row('b', 170), row('', 60)], 3, 'a'],
    ['a failed there alone', [row('', 60), row('a', 9, 1), row('', 60)], 3, 'b'],
    ['a has passed it: once is chance', [row('', 60), row('a', 9, 1), row('a', 40), row('', 60)], 3, 'ab'],
    ['twice is not', [row('', 60), row('a', 9, 1), row('', 60), row('a', 9, 1), row('a', 40), row('', 60)], 3, 'b'],
    ['another chat ran it here meanwhile', [row('', 60), row('', 60, 1, { session: 't' }), row('a', 9, 1)], 3, 'b'],
    ['a week ago', [row('', 60), row('a', 9, 1, week), row('', 60)], 3, 'ab'],
    ['it failed on both', [row('', 60, 1), row('a', 9, 1), row('', 60)], 3, 'ab'],
    ['the runs here were crowded', [row('', 120, 0, { crowd: 4 })], 1, ''],
  ]
  const GB = 2 ** 30,
    room = (o: Partial<PoolRoom> = {}): PoolRoom => ({
      ...{ cores: 8, memory: 16 * GB, total: { cores: 8, memory: 16 * GB }, running: 0, waiting: 0 },
      ...o,
    })
  // where it runs, the best first; else ? and where it waits, with the seconds at home before. The chat's own host is a dot.
  type Rooms = { home?: Partial<PoolRoom>; a?: Partial<PoolRoom> | null; b?: Partial<PoolRoom> }
  const goes = (rows: Row[], crowd: number, r: Rooms = {}, beside = 0) => {
    const { ms, others, fresh } = spotsOf(rows, [a, b], crowd, beside, NOW),
      rooms = { a: r.a === null ? null : room(r.a), b: room(r.b) }
    const { now, queue, after } = choosePlace(
      needOf(rows),
      { id: '', ms, room: room(r.home) },
      others.map((x) => ({ ...x, room: rooms[x.id as 'a' | 'b'] })),
      120_000,
      fresh,
    )
    return (now.length ? now : ['?', ...queue]).map((x) => (x || '.') + (after[x] ? after[x] / 1000 : '')).join('')
  }
  for (const [why, rows, crowd, want] of cases) expect(goes(rows, crowd), why).toBe(`${want}.`)
  // the project's own lock makes its commands wait for each other here, whatever is free
  const locked = [row('', 90, 0, { beside: 2 }), row('', 60, 0, { beside: 1 }), row('', 30)]
  expect([0, 1, 2].map((n) => goes(locked, 1, {}, n))).toEqual(['.', '.', 'ab.'])
  // The break: a host gets more than its memory holds, or a command goes where it ends later than here after a wait.
  const six = [row('a', 60, 0, { cores: 4, memory: 4.8 * GB }), row('', 60, 0, { cores: 4 })],
    busy = { cores: 1, running: 1 },
    small = { memory: 5 * GB, running: 1 }
  const places: [string, Row[], Rooms, string][] = [
    ['no cores here', six, { home: busy }, 'a'],
    ['no memory here', six, { home: small }, 'a'],
    ['a has none either: the slow b waits', six, { home: busy, a: small }, '?ab65.'],
    ['b is too slow', [row('b', 180), ...six], { home: busy, a: small }, '?a.'],
    ['a never holds it', six, { home: busy, a: { total: { cores: 8, memory: 5 * GB } }, b: busy }, '?b65.'],
    ['a says nothing', six, { home: busy, a: null, b: busy }, '?b65.'],
    ['others wait there first', six, { home: busy, a: { waiting: 1 }, b: busy }, '?ab65.'],
    ['no measure, no time known: it wants a host to itself', [], { home: busy, a: { running: 1 } }, 'b'],
    ['one without a measure runs there', six, { home: busy, a: { running: 1, alone: true } }, '?ab65.'],
  ]
  for (const [why, rows, r, want] of places) expect(goes(rows, 1, r), why).toBe(want)
  // somebody else's load takes the cores, not the turn of the only command
  expect(noPlace(room({ cores: 0 }), { cores: 4, memory: GB })).toBeNull()
  // The break: a failure of another host's own reaches the agent as the program's.
  const known: [Row[], boolean][] = [
    [[row('', 60)], false],
    [[row('', 60, 1), row('', 60)], true],
    [[row('a', 9), row('', 60, 1)], false],
    [[row('', 60, 1, { session: 't' }), row('', 60)], false],
    [[row('a', 9, 1), row('', 60, 1)], true],
    [[row('a', 9, 1), row('a', 9), row('', 60)], false],
  ]
  for (const [rows, want] of known) expect(failsHere(rows, 's')).toBe(want)
})

// The break: a variable that the adapter or the agent sets (the chat's token) goes to another host with a command.
test('only what the command line sets goes with a program', async () => {
  const at = mkdtempSync(join(tmpdir(), 'dd-shim-')),
    base = { PATH: process.env.PATH, HOME: at, SHELL: '/bin/sh', KEY: 'old' },
    heavy = makeShim(join(at, 'x.heavy'), join(at, 'ask.json'), base)
  const env = heavyEnv(heavy, { ...base, KEY: 'token', CONFIG: '{"token":"a"}' })
  // as the agent starts it, with a name of its own
  const p = Bun.spawn([env.SHELL!, '-c', 'CI=1 env -0'], { env: { ...env, AGENT_KEY: 'b' }, stdout: 'pipe' })
  const got = (await new Response(p.stdout).text()).split('\0').filter(Boolean)
  const all = Object.fromEntries(got.map((x) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]))
  expect([all.KEY, all.AGENT_KEY]).toEqual(['token', 'b'])
  const sent = setNow(all, readFileSync(heavy.had, 'utf8'), all.DUCKDOCK_HAD!)
  expect([sent.CI, sent.KEY, sent.CONFIG, sent.AGENT_KEY]).toEqual(['1', undefined, undefined, undefined])

  // The break: a command line that puts another dir in front of PATH passes the wrappers by, and so the pool's queue.
  const front = join(at, 'front'),
    line = `PATH='${front}':"$PATH"; bun test; sh -c 'bun test'`
  mkdirSync(front)
  writeFileSync(join(front, 'bun'), '#!/bin/sh\necho past', { mode: 0o755 })
  writeFileSync(join(heavy.dir, '../run'), '#!/bin/sh\necho wrapper')
  const out = (sh: string, x: string, e: typeof env) => Bun.spawnSync([sh, '-c', x], { env: e }).stdout.toString()
  expect(out(env.SHELL!, line, env)).toStartWith('wrapper\n')
  for (const sh of ['bash', 'zsh'].filter((x) => Bun.which(x)))
    expect(out(sh, `alias bun=x\n. '${heavy.envFile}'\n${line}`, { PATH: base.PATH! }), sh).toBe('wrapper\nwrapper\n')
})

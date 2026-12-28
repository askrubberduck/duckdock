// The pool's two rules: what counts as heavy, and where it runs.
import { expect, test } from 'bun:test'

import { heavyClass } from './heavy-class.ts'
import { better, failsHere, type Row } from './heavy-log.ts'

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
      'bun test a.test.ts',
      'bun run test:unit',
      'npm run all',
      'cargo test',
      'go test ./...',
      'uv run pytest -q',
      'pytest -W error',
    ],
    check: [
      'bun run typecheck',
      'npx tsc --noEmit',
      'pnpm typecheck',
      'npm run check:ci',
      'pnpm exec eslint .',
      'ruff check',
    ],
    build: [
      'npm run build',
      'tsc',
      'cargo build',
      'npm run types',
      'npm run unit',
      'npm run test:e2e',
      'pytest --junitxml=a.xml',
    ],
    null: [
      ...['bun run dev', 'bun run test:watch', 'npm run check:db', 'npm run build:site', 'npm run mixed', 'npm test'],
      ...['bun test --watch', 'npm ci', 'pnpm install', 'npm publish', 'cargo run', 'gradle test deploy', 'vitest'],
      ...[
        'npm run test:gen',
        'npm run check:all',
        'npm run lint:fix',
        'npm run lint',
        'npx eslint --fix .',
        'bun test -u',
        'biome check --write .',
      ],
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
      ...{ cores: null, memory: null },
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
    ['another chat ran it here meanwhile', [row('', 60), row('', 60, 1, { session: 't' }), row('a', 9, 1)], 3, 'b'],
    ['a week ago', [row('', 60), row('a', 9, 1, week), row('', 60)], 3, 'ab'],
    ['it failed on both', [row('', 60, 1), row('a', 9, 1), row('', 60)], 3, 'ab'],
    ['the runs here were crowded', [row('', 120, 0, { crowd: 4 })], 1, ''],
  ]
  for (const [why, rows, crowd, want] of cases)
    expect(
      better(rows, [a, b], crowd, NOW)
        .map((h) => h.machine)
        .join(''),
      why,
    ).toBe(want)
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

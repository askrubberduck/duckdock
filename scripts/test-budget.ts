// The ceiling of the test suite, per zone: `bun run check` fails above it. Only the human raises a number in
// test-budget.json, and the PR names the break that the new tests catch. See .agents/rules/tests.md.
import { Glob } from 'bun'

import budget from './test-budget.json'

type Zone = keyof typeof budget
const zoneOf = (file: string): Zone => {
  const dir = file.split('/')[1]!
  if (dir === 'i18n') return 'app'
  return dir in budget ? (dir as Zone) : 'core'
}
const TEST = /^\s*(?:test|it)(?:\.\w+(?:\([^)]*\))?)*\s*[<(]/gm

const used = Object.fromEntries(Object.keys(budget).map((z) => [z, { tests: 0, lines: 0 }])) as typeof budget
for (const file of new Glob('src/**/*.test.{ts,tsx}').scanSync('.')) {
  const text = await Bun.file(file).text()
  const zone = used[zoneOf(file)]
  zone.tests += text.match(TEST)?.length ?? 0
  zone.lines += text.split('\n').length - 1
}

if (process.argv.includes('--print')) console.log(JSON.stringify(used, null, 2))
else {
  const over = (Object.keys(budget) as Zone[]).flatMap((z) =>
    (['tests', 'lines'] as const)
      .filter((k) => used[z][k] > budget[z][k])
      .map((k) => `${z}: ${used[z][k]} ${k}, the ceiling is ${budget[z][k]}`),
  )
  if (over.length) {
    console.error(
      `Too many tests.\n  ${over.join('\n  ')}\n`
        + 'Extend or replace a test that is there, or delete one that catches no important break (.agents/rules/tests.md).\n'
        + 'Only the human raises the ceiling in scripts/test-budget.json.',
    )
    process.exit(1)
  }
}

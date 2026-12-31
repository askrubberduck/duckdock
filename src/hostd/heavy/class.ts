// Which programs that a chat's agent starts are heavy: tests, type checkers, linters, compilers. The list is duckdock's
// own, so nobody keeps one. Only what may run twice, or on another host, with nothing done outside the project: anything
// unknown is null and runs as the agent wrote it.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// build: it leaves files that git mostly ignores (a report too), which would stay on the other host, so it is timed and
// moved only if the project names them (sessions/heavy.ts outsOf).
export type HeavyClass = 'test' | 'check' | 'build'

const has = (a: string[], ...x: string[]) => a.some((v) => x.includes(v))
const first =
  (t: Record<string, HeavyClass>) =>
  (a: string[]): HeavyClass | null =>
    (Object.hasOwn(t, a[0] ?? '') && t[a[0]!]) || null
const always = (c: HeavyClass) => () => c
const tasks = (a: string[]): HeavyClass | null => {
  const t = a.filter((x) => !x.startsWith('-') && x !== 'clean')
  return t.length !== 1
    ? null
    : (({ test: 'test', check: 'test', verify: 'test', build: 'build' } as const)[t[0]!] ?? null)
}
// Node's own runner: --test before the script's name, which else gets it as its own argument.
const NODE_VALUE = ['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions']
const nodeTest = (a: string[]): HeavyClass | null => {
  const before = a.slice(0, Math.max(0, a.indexOf('--test')))
  return a.includes('--test') && before.every((x, i) => x.startsWith('-') || NODE_VALUE.includes(before[i - 1] ?? ''))
    ? 'test'
    : null
}
const PROGRAMS: Record<string, (a: string[]) => HeavyClass | null> = {
  tsc: (a) => (has(a, '--noEmit') ? 'check' : 'build'),
  vitest: first({ run: 'test' }),
  jest: always('test'),
  node: nodeTest,
  pytest: always('test'),
  oxlint: always('check'),
  eslint: always('check'),
  mypy: always('check'),
  pyright: always('check'),
  ruff: first({ check: 'check' }),
  biome: first({ check: 'check', lint: 'check', ci: 'check' }),
  cargo: first({ test: 'test', nextest: 'test', check: 'check', clippy: 'check', build: 'build' }),
  go: first({ test: 'test', vet: 'check', build: 'build' }),
  gradle: tasks,
  mvn: tasks,
}
const RUNNERS = ['bun', 'bunx', 'npm', 'npx', 'pnpm', 'yarn', 'uv']
export const HEAVY_NAMES = [...Object.keys(PROGRAMS), ...RUNNERS]

const WAITS = /^(-w|-h|--?(watch\w*|ui|inspect\S*|help|version))(=|$)/
// What a script must not do on another host, or twice: it leaves the project, or never ends.
const OUTSIDE =
  /\b(deploy|publish|release|push|migrat\w*|seed|docker|podman|kubectl|terraform|ssh|scp|rsync|gh|git|curl|wget|sudo|xcodebuild|dev|serve|start|watch|preview)\b|--watch/i
// It changes the project's files: the clean run that changed none says nothing of the next one.
const WRITES =
  /(^|\s)(-u|-w|--?(fix|write|apply|update|unsafe|allow-dirty|snapshot-update|inline-snapshot|test-update-snapshots)[\w-]*)(=|\s|$)/
// A script's shell writes a file, or a formatter or a generator does.
const WRITES_BODY =
  />(?!&|\s*\/dev\/null)|\btee\b|\b(codegen|generate)\b|\b(oxfmt|prettier|black|gofmt|rustfmt|(ruff|biome) format|cargo fmt)\b(?!.*(--check|--list-different|-l\b))/
const WRITES_NAME = /[:._-](fix|write|update|format|fmt)\b/i
const LEAVES =
  /(^|\s)(-o|--?(cov|coverage|coverprofile|junit|outdir|outfile|output(?!-?format)|report(?!er\b|-unused)|reporter-outfile|test-reporter-destination|cpuprofile|memprofile|html)[\w.-]*)(=|\s|$)/i
const NAMED = /^(tests?|check|lint|type-?check|types|tsc|build|compile)(?=[:._-]|$)/
const CLASS: Record<string, HeavyClass> = { test: 'test', tests: 'test', build: 'build', compile: 'build' }

type Scripts = Record<string, unknown>
function script(name: string, rest: string[], scripts: Scripts): HeavyClass | null {
  const body = Object.hasOwn(scripts, name) ? scripts[name] : undefined
  if (typeof body !== 'string') return program(name, rest)
  if (OUTSIDE.test(name) || OUTSIDE.test(body) || WRITES_NAME.test(name) || WRITES.test(body) || WRITES_BODY.test(body))
    return null
  if (LEAVES.test(body) || /\btsc\b(?!.*--noEmit)/.test(body)) return 'build'
  // bun, npm and yarn run these too
  if ([`pre${name}`, `post${name}`].some((x) => Object.hasOwn(scripts, x))) return 'build'
  const named = NAMED.exec(name)
  if (named) return CLASS[named[1]!] ?? 'check'
  const parts = body.split('&&').map((x) => {
    const [n = '', ...a] = x.trim().split(/\s+/)
    return program(n, a)
  })
  return parts.includes(null) ? null : parts.includes('build') ? 'build' : parts.includes('test') ? 'test' : 'check'
}
const program = (n: string, a: string[]) => (Object.hasOwn(PROGRAMS, n) ? PROGRAMS[n]!(a) : null)

// scripts: those of the package.json that the command finds.
export function heavyClass(name: string, args: string[], scripts: Scripts = {}): HeavyClass | null {
  if (args.some((x) => WAITS.test(x) || WRITES.test(x))) return null
  const cls = classOf(name, args, scripts)
  return cls && args.some((x) => LEAVES.test(x)) ? 'build' : cls
}
function classOf(name: string, args: string[], scripts: Scripts): HeavyClass | null {
  if (!RUNNERS.includes(name)) return program(name, args)
  const a = args.filter((x, i) => !(i < 2 && ['--silent', '-s', '--bun'].includes(x))),
    [verb = '', ...rest] = a
  if (name === 'npx' || name === 'bunx') return program(verb, rest)
  if (name === 'uv') return verb === 'run' ? program(rest[0] ?? '', rest.slice(1)) : null
  if (name === 'bun' && verb === 'test') return 'test'
  if (name === 'bun' && verb === 'x') return program(rest[0] ?? '', rest.slice(1))
  if (verb === 'exec' && name !== 'bun') return program(rest[0] ?? '', rest.slice(1))
  if (verb === 'run') return rest[0] ? script(rest[0], rest.slice(1), scripts) : null
  if (verb === 't' || verb === 'test') return script('test', rest, scripts)
  return name === 'pnpm' || name === 'yarn' ? script(verb, rest, scripts) : null
}

// The scripts of the nearest package.json from dir up to root.
export function scriptsAt(dir: string, root: string): Scripts {
  for (let d = dir; ; d = dirname(d)) {
    const f = join(d, 'package.json')
    if (existsSync(f))
      try {
        const { scripts } = JSON.parse(readFileSync(f, 'utf8')) as { scripts?: Scripts }
        return scripts && typeof scripts === 'object' ? scripts : {}
      } catch {
        return {}
      }
    if (d === root || d === dirname(d)) return {}
  }
}

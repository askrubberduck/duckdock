// dist/THIRD_PARTY_NOTICES.md: duckdock's licence, then the licence texts of what its binaries and the app carry. A
// release ships it (scripts/release.sh), so do the tap and the desktop app's Resources. Built, not committed: a
// dependency bump would leave a committed copy behind. It wants every shipped platform's packages installed
// (bun install --os='*' --cpu='*'), cargo, and the network for the licences that come in no package.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const root = join(import.meta.dir, '..')
const LEGAL = /^(licen[cs]e|third[-_]party|copying|notice|unlicense|patents|authors-|ffmpeg-source)/i
// What no binary carries: typescript (a peer that is a development tool), the agent SDK's own claude (hostd runs the
// host's), and OpenTUI's packages for the platforms that duckdock has no build for.
const SHIPPED = ['darwin-arm64', 'linux-x64', 'linux-arm64'].map((t) => `@opentui/core-${t}`)
const notShipped = (name: string) =>
  name === 'typescript'
  || name.startsWith('@anthropic-ai/claude-agent-sdk-')
  || (name.startsWith('@opentui/core-') && !SHIPPED.includes(name))

interface Part {
  name: string
  license: string
  source: string
  texts: string[]
}
interface Manifest {
  name: string
  version: string
  license?: string
  repository?: string | { url?: string }
  homepage?: string
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

// lru_map keeps its licence at the end of its README.
function inReadme(dir: string) {
  const text = /^# MIT license\n([\s\S]+)/m.exec(readFileSync(join(dir, 'README.md'), 'utf8'))?.[1]
  if (!text) throw new Error(`${dir}/README.md has no licence`)
  return text.trim()
}

const textsOf = (dir: string) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && LEGAL.test(f.name))
    .map((f) => f.name)
    .sort()
    .map((f) => readFileSync(join(dir, f), 'utf8').replaceAll('\r\n', '\n').trim())

function installed(from: string, name: string): string | null {
  for (let d = from; ; d = dirname(d)) {
    const p = join(d, 'node_modules', name)
    if (existsSync(join(p, 'package.json'))) return p
    if (d === dirname(d)) return null
  }
}

function npm(): Part[] {
  const parts = new Map<string, Part>()
  const walk = (dir: string) => {
    const m: Manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    for (const name of Object.keys({ ...m.dependencies, ...m.optionalDependencies, ...m.peerDependencies })) {
      if (notShipped(name)) continue
      const p = installed(dir, name)
      if (!p) {
        if (m.dependencies?.[name] || SHIPPED.includes(name))
          throw new Error(`${name} is not installed: run bun install --os='*' --cpu='*'`)
        continue
      }
      if (parts.has(p)) continue
      const d: Manifest = JSON.parse(readFileSync(join(p, 'package.json'), 'utf8'))
      if (!d.license) throw new Error(`${name} names no licence`)
      const repo = typeof d.repository === 'string' ? d.repository : d.repository?.url
      parts.set(p, {
        name: `${d.name} ${d.version}`,
        license: d.license,
        source: repo ?? d.homepage ?? `https://www.npmjs.com/package/${d.name}`,
        texts: name === 'lru_map' ? [inReadme(p)] : textsOf(p),
      })
      walk(p)
    }
  }
  walk(root)
  return [...parts.values()]
}

function crates(): Part[] {
  const run = (cmd: string[]) => {
    const r = Bun.spawnSync(cmd, { cwd: join(root, 'desktop/src-tauri'), stderr: 'inherit' })
    if (!r.success) throw new Error(`${cmd.join(' ')} failed`)
    return r.stdout.toString()
  }
  const target = /^host: (.+)$/m.exec(run(['rustc', '-vV']))![1]!
  const meta: {
    packages: {
      name: string
      version: string
      license: string | null
      source: string | null
      repository: string | null
      manifest_path: string
    }[]
  } = JSON.parse(run(['cargo', 'metadata', '--format-version', '1', '--locked', '--filter-platform', target]))
  return meta.packages
    .filter((p) => p.source)
    .map((p) => {
      if (!p.license) throw new Error(`crate ${p.name} names no licence`)
      return {
        name: `${p.name} ${p.version}`,
        license: p.license,
        source: p.repository ?? `https://crates.io/crates/${p.name}`,
        texts: textsOf(dirname(p.manifest_path)),
      }
    })
}

const GH = 'https://raw.githubusercontent.com'
async function fetched(path: string) {
  const r = await fetch(`${GH}/${path}`, { signal: AbortSignal.timeout(30_000) })
  if (!r.ok) throw new Error(`${GH}/${path}: HTTP ${r.status}`)
  return (await r.text()).replaceAll('\r\n', '\n').trim()
}
// Bun's LICENSE.md only links to the licences of the libraries that it links statically.
const BUN = [
  `oven-sh/bun/bun-v${Bun.version}/LICENSE.md`,
  'WebKit/WebKit/main/Source/JavaScriptCore/COPYING.LIB',
  'tinycc/tinycc/mob/COPYING',
  'google/boringssl/main/LICENSE',
  'unicode-org/icu/main/LICENSE',
  'cloudflare/lol-html/main/LICENSE',
  'litespeedtech/lsquic/master/LICENSE',
  'litespeedtech/lsquic/master/LICENSE.chrome',
  'litespeedtech/ls-qpack/master/LICENSE',
  'simdutf/simdutf/master/LICENSE-MIT',
  'uNetworking/uSockets/master/LICENSE',
  'google/highway/master/LICENSE',
  'aklomp/base64/master/LICENSE',
  'jacobsandlund/uucode/main/LICENSE.md',
]
// The licence of a package or crate that brings no file with it, from its repository.
const MISSING: [RegExp, string][] = [
  [/^react-devtools-core /, 'facebook/react/main/LICENSE'],
  [/^(@rrweb\/|rrweb|rrdom)/, 'rrweb-io/rrweb/main/LICENSE'],
  [/^standardwebhooks /, 'standard-webhooks/standard-webhooks/main/libraries/javascript/LICENSE'],
  [/^werift /, 'shinyoshiaki/werift-webrtc/master/LICENSE'],
  [/^(objc2|block2|dispatch2)\b/, 'madsmtm/objc2/main/LICENSE-MIT.txt'],
  [/^alloc-stdlib /, 'dropbox/rust-alloc-no-stdlib/master/LICENSE'],
  [/^selectors /, 'servo/servo/main/LICENSE'],
]
// The grammars that OpenTUI carries as .wasm files.
const GRAMMARS = {
  'tree-sitter-javascript': 'tree-sitter/tree-sitter-javascript/master',
  'tree-sitter-typescript': 'tree-sitter/tree-sitter-typescript/master',
  'tree-sitter-markdown': 'tree-sitter-grammars/tree-sitter-markdown/split_parser',
  'tree-sitter-zig': 'tree-sitter-grammars/tree-sitter-zig/master',
}
const repoOf = (path: string) => `https://github.com/${path.split('/').slice(0, 2).join('/')}`

async function complete(parts: Part[]) {
  for (const p of parts) {
    const path = MISSING.find(([re]) => re.test(p.name))?.[1]
    if (path) p.texts.push(await fetched(path))
    if (!p.texts.length) throw new Error(`${p.name} brings no licence text: add it to MISSING`)
  }
  return parts.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

const own = readFileSync(join(root, 'LICENSE'), 'utf8').trim()
// Icons whose paths are in the source (src/app/ui/icons.tsx), so no package brings their licence.
const lucide = /\/\/ (Copyright \(c\) for portions of Lucide[\s\S]*?)\n\n/.exec(
  readFileSync(join(root, 'src/app/ui/icons.tsx'), 'utf8'),
)?.[1]
if (!lucide) throw new Error('src/app/ui/icons.tsx has no Lucide notice')
const icons: Part[] = [
  { name: 'Lucide', license: 'ISC', source: 'https://lucide.dev', texts: [lucide.replaceAll('\n// ', '\n')] },
  {
    name: 'Lobe Icons',
    license: 'MIT',
    source: 'https://github.com/lobehub/lobe-icons',
    texts: [own.replace(/^Copyright .*$/m, 'Copyright (c) 2023 LobeHub')],
  },
]

const runtime: Part = {
  name: `Bun ${Bun.version}`,
  license: 'MIT, with JavaScriptCore under LGPL-2',
  source: `https://github.com/oven-sh/bun/tree/bun-v${Bun.version}`,
  texts: await Promise.all(BUN.map(fetched)),
}
const grammars = await Promise.all(
  Object.entries(GRAMMARS).map(async ([name, path]): Promise<Part> => ({
    name,
    license: 'MIT',
    source: repoOf(path),
    texts: [await fetched(`${path}/LICENSE`)],
  })),
)
const groups: [string, Part[]][] = [
  ['Runtime', [runtime]],
  ['Packages in the binaries', await complete(npm())],
  ['Grammars in OpenTUI', grammars],
  ['Icons', icons],
  ['Crates in the desktop app', await complete(crates())],
]
const users = new Map<string, string[]>() // a licence text: the parts that come with it
for (const p of groups.flatMap(([, ps]) => ps)) for (const t of p.texts) users.set(t, [...(users.get(t) ?? []), p.name])
// A fence longer than any in the texts.
const FENCE = '`'.repeat(8)

const out = [
  '# duckdock and third-party licences',
  'duckdock itself is under the MIT license:',
  `${FENCE}text\n${own}\n${FENCE}`,
  'The parts below keep their own licences.',
  ...groups.flatMap(([title, ps]) => [
    `## ${title}`,
    ps.map((p) => `- ${p.name}: ${p.license}. ${p.source}`).join('\n'),
  ]),
  '## Licence texts',
  ...[...users].flatMap(([text, names]) => [
    `### ${[...new Set(names)].join(', ')}`,
    `${FENCE}text\n${text}\n${FENCE}`,
  ]),
]
mkdirSync(join(root, 'dist'), { recursive: true })
writeFileSync(join(root, 'dist/THIRD_PARTY_NOTICES.md'), `${out.join('\n\n')}\n`)

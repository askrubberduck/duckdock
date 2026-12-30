// A kit's install.sh on this host: run once per sha256 (kit_runs); a run cut by a stop is unknown at the next start,
// and only kit.rerun runs it again. It says the setup item it runs now (KitScript.step) by a line of its own output,
// `echo "@@duckdock step <id>"`, and the one that failed by `@@duckdock failed <id>` after what that printed: such
// lines set step and why, and stay out of the log.
import type { Database } from 'bun:sqlite'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { type Kit, scriptSteps, sha256 } from '../../kits/kit.ts'
import { Duration } from '../../lib/time.ts'
import type { KitScript } from '../../protocol.ts'
import { table } from '../schema.ts'
import type { KitEnv, KitSteps } from './steps.ts'

type Run = {
  kit: string
  sha: string
  state: KitScript['state']
  code: number | null
  at: number
  ms: number | null // null: it runs, was cut, or an earlier build ran it
  why: string | null
}
const SCRIPT_MS = 30 * Duration.Minute // install.sh at most
// install.sh's step and failed lines (the module's head), at a line's start in its output.
const MARK = /^@@duckdock (step|failed) ([a-z0-9-]+)\r?(?:\n|$)/gm

export function createKitScript(o: {
  home: string
  raw: Database
  steps: KitSteps
  env: (secrets: string[]) => KitEnv
  redact: (s: string) => string // a stored text on its way out, by today's secrets
  changed: () => void
}) {
  const { alive, say, cut, causeOf, lastLine, lastOf, exec } = o.steps
  table(
    o.raw,
    `
    CREATE TABLE IF NOT EXISTS kit_runs (
      kit TEXT PRIMARY KEY,
      sha TEXT NOT NULL,
      state TEXT NOT NULL,
      code INTEGER,
      at INTEGER NOT NULL,
      ms INTEGER,
      why TEXT
    )
  `,
  )
  o.raw.run("UPDATE kit_runs SET state = 'unknown' WHERE state = 'running'") // a run this hostd's stop cut
  const q = {
    get: o.raw.query<Run, [string]>('SELECT * FROM kit_runs WHERE kit = ?'),
    set: o.raw.query(
      'INSERT OR REPLACE INTO kit_runs (kit, sha, state, code, at, ms, why) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ),
    del: o.raw.query('DELETE FROM kit_runs WHERE kit = ?'),
  }
  const scripts = new Map<string, Pick<KitScript, 'step' | 'n' | 'of' | 'ask'>>() // by kit: its install.sh's run now
  const dirOf = (name: string) => join(o.home, 'kits-applied', `${name}.d`)

  // True: install.sh ran now. mended: an npm tool it may need came in this run, so one that failed runs again.
  async function run(name: string, kit: Kit, force: boolean, mended: boolean): Promise<boolean> {
    alive(name)
    const f = kit.files.get('install.sh')
    if (!f) return false
    const sha = sha256(f.data)
    const last = q.get.get(name)
    // ran (or was cut, or failed) for this text: the human reruns it
    if (!force && last?.sha === sha && !(mended && last.state === 'failed')) return false
    const dir = dirOf(name)
    rmSync(dir, { recursive: true, force: true })
    for (const [p, x] of kit.files) {
      mkdirSync(dirname(join(dir, p)), { recursive: true })
      writeFileSync(join(dir, p), x.data, { mode: x.x ? 0o755 : 0o644 })
    }
    const at = Date.now(),
      from = o.steps.said(name)
    q.set.run(name, sha, 'running', null, at, null, null)
    o.changed()
    const env = o.env(kit.manifest.secrets ?? [])
    const now: Pick<KitScript, 'step' | 'n' | 'of' | 'ask'> = {}
    scripts.set(name, now)
    // ponytail: a step line split across two of redactStream's chunks stays in the log; echo writes it whole
    let text = '' // the step's output, its end
    const failed = new Map<string, string | undefined>() // by item: the line before its failed mark
    const out = (s: string) => {
      let at = 0
      const kept = s.replace(MARK, (m: string, what: string, id: string, i: number) => {
        text = (text + s.slice(at, i)).slice(-4096)
        at = i + m.length
        if (what === 'step') ((text = ''), begin(id), o.changed())
        else if (!failed.has(id)) failed.set(id, lastOf(text))
        return ''
      })
      text = (text + s.slice(at)).slice(-4096)
      return kept
    }
    const steps = scriptSteps(new TextDecoder().decode(f.data)),
      begun = new Set<string>()
    const begin = (id: string) => {
      now.step = id
      if (steps.has(id)) begun.add(id)
      if (begun.size) Object.assign(now, { n: begun.size, of: steps.size })
    }
    const code = await exec(name, ['sh', 'install.sh'], dir, env, SCRIPT_MS, {
      to: (a) => {
        if (a) now.ask = { ...a, text: a.text.replace(MARK, '').trim() }
        else delete now.ask
        o.changed()
      },
      out,
    }).finally(() => scripts.delete(name))
    // A script that setupKit made goes on after a failure and ends with the failed items: them first, then each cause.
    const causes = (code: number | null) => {
      if (!failed.size || !lastLine(name, from)?.startsWith('duckdock: failed: ')) return null
      const each = [...failed].flatMap(([id, l]) => (l ? [`${id}: ${l}`] : []))
      return `exit ${code}: ${(failed.size > 1 || !each.length ? [[...failed.keys()].join(', '), ...each] : each).join(' · ')}`
    }
    const end = Date.now(),
      why = code === 0 ? null : cut(causes(code) ?? causeOf(name, code, from))
    q.set.run(name, sha, code === 0 ? 'ok' : 'failed', code, end, end - at, why)
    o.changed()
    say(name, `install.sh exited ${code}\n`)
    return true
  }

  return {
    run,
    failed: (name: string) => q.get.get(name)?.state === 'failed',
    // none: no install.sh, or a run of another text: not this version's
    state: (name: string, kit: Kit): KitScript | undefined => {
      const f = kit.files.get('install.sh'),
        r = f && q.get.get(name)
      if (!r || r.sha !== sha256(f.data)) return undefined
      const now = r.state === 'running' ? scripts.get(name) : undefined
      return {
        state: now?.ask ? 'asks' : r.state,
        code: r.code,
        at: r.at,
        ...(r.ms !== null && { ms: r.ms }),
        ...(r.why !== null && { why: o.redact(r.why) }),
        ...now,
      }
    },
    drop: (name: string) => {
      q.del.run(name)
      rmSync(dirOf(name), { recursive: true, force: true })
    },
  }
}

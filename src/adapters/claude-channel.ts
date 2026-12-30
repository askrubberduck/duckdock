import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { newer } from '../hostd/agents/updates.ts'
import { agentHome } from '../node/proc.ts'
import type { AgentChannel, AgentModule } from '../protocol.ts'
import { claudeChannel, claudeSettingsFile } from '../schema/external/external.ts'

export const MANAGED =
  process.platform === 'darwin'
    ? '/Library/Application Support/ClaudeCode/managed-settings.json'
    : '/etc/claude-code/managed-settings.json'
// Each settings file that parses with schema, in the order given; a file not there, not JSON or not of the schema: none,
// as the CLI reads none either.
export function settingsOf<T>(files: string[], schema: { safeParse: (x: unknown) => { data?: T } }): T[] {
  return files.flatMap((f) => {
    try {
      const d = schema.safeParse(JSON.parse(readFileSync(f, 'utf8'))).data
      return d ? [d] : []
    } catch {
      return []
    }
  })
}
export const configDir = (env: Record<string, string | undefined>) => agentHome('claude', env)

// The release channel that `claude update` and its auto-update follow (autoUpdatesChannel, latest when unset): the user
// settings, then the managed file and its managed-settings.d/*.json in name order; the later wins. hostd runs the update
// from the home dir, so no project's file counts. ponytail: server-managed and MDM policies are not read; read them if
// an organization sets the channel there.
export const channel = (env: Record<string, string | undefined>, managed = MANAGED): AgentChannel => {
  const dir = `${managed.slice(0, -'.json'.length)}.d`
  let drop: string[] = []
  try {
    drop = readdirSync(dir)
      .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
      .sort()
      .map((f) => join(dir, f))
  } catch {} // no drop-in dir
  const last = (files: string[]) =>
    settingsOf(files, claudeChannel)
      .map((s) => s.autoUpdatesChannel)
      .findLast((c) => !!c)
  const m = last([managed, ...drop])
  return m ? { channel: m, managed: true } : { channel: last([join(configDir(env), 'settings.json')]) ?? 'latest' }
}

// The human's channel into the user settings (autoUpdatesChannel): one key set, every other key, their order and the
// file's indent kept. A switch to stable sets minimumVersion to the installed version (pin), never lower than one set
// there: Claude Code would else go back to the older stable one. null: the key goes, if it still is what duckdock wrote
// (was); the human's own value stays. The new text goes beside the real file and a rename puts it in place: a reader never sees half a
// file, and a linked settings.json (a dangling one too) stays a link, its target's mode kept. A file that is not a JSON
// object stays as it is: an error.
// ponytail: a write of Claude Code's own (/config) between the read and the rename is lost; Claude Code takes no lock
// to share. ponytail: the new file is hostd's user's, as Claude Code's own is: one user runs both.
export const setChannel: NonNullable<AgentModule['setChannel']> = (env, c, { was, pin }) => {
  const f = join(configDir(env), 'settings.json')
  let link = false
  try {
    link = lstatSync(f).isSymbolicLink()
  } catch {} // none there yet
  let real = f
  try {
    real = realpathSync(f)
  } catch {
    if (link) real = resolve(dirname(f), readlinkSync(f)) // a dangling link: its target is made
  }
  let text = '',
    mode = 0o600
  try {
    text = readFileSync(real, 'utf8')
    mode = statSync(real).mode & 0o777
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  let json: unknown = {}
  try {
    if (text.trim()) json = JSON.parse(text)
  } catch {
    throw new Error(`${f} is not JSON: Claude Code's channel not set`)
  }
  const r = claudeSettingsFile.safeParse(json)
  if (!r.success) throw new Error(`${f} is not a JSON object: Claude Code's channel not set`)
  const now = r.data.autoUpdatesChannel,
    min = r.data.minimumVersion
  if (c === null ? !was || now !== was : now === c) return false
  const next = {
    ...r.data,
    ...(c && { autoUpdatesChannel: c }),
    ...(c === 'stable' && pin && !(typeof min === 'string' && !newer(pin, min)) && { minimumVersion: pin }),
  }
  if (c === null) delete next.autoUpdatesChannel
  mkdirSync(dirname(real), { recursive: true })
  const tmp = `${real}.duckdock-${process.pid}`
  writeFileSync(tmp, `${JSON.stringify(next, null, /^[ \t]+(?=")/m.exec(text)?.[0] ?? 2)}\n`, { mode })
  try {
    renameSync(tmp, real)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
  return true
}

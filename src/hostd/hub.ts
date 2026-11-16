// The hub: this hostd keeps a connection to each member hostd, as a client does (conn.ts createClient), with no
// client open. Its store is its own ssh_config, one Host block a member, and the members' host keys, under
// $DUCKDOCK_HOME/hub; it logs in with its own key there. No jump hosts: a hop would read none of this. Its members'
// agents get their tickets from it: it relays them (tracker.offer) with the trackers a client synced here, and
// touches nothing else of theirs but their factory tickets: it places them on one member each (hub-line.ts).
import type { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

import { createClient } from '../client/conn.ts'
import { blocks } from '../client/hosts.ts'
import { aliasOf, kv } from '../client/sshconfig.ts'
import type { Client } from '../client/types.ts'
import type { HubLines, Params } from '../protocol.ts'
import type { Trackers } from '../tickets.ts'
import { createHubLine } from './hub-line.ts'
import type { McpRunner } from './mcp-run.ts'
import { runFile } from './proc.ts'

// What a member's block may say: where it is and as whom. Anything else (ProxyCommand, LocalCommand, …) would run here.
const KEYS = new Set(['host', 'hostname', 'user', 'port'])
const JOIN_MS = 10_000 // hub.set's wait for its members to come on line, to take them

// run: this host's MCP servers, offered to the members and run here for their chats.
// raw: this host's db (the claims); lines: hub.lines changed.
export function createHub(
  home: string,
  log: (s: string) => void,
  trackers: () => Trackers,
  raw: Database,
  lines: (l: HubLines) => void,
  run?: McpRunner,
) {
  const dir = join(home, 'hub'),
    config = join(dir, 'ssh_config'),
    key = join(dir, 'id_ed25519'),
    named = join(dir, 'name')
  let client: Client | null = null
  // Its name, as its members keep it (hub.join): made once, so a hub moved elsewhere is another.
  const self = () => {
    if (!existsSync(named)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(named, `${hostname()}-${crypto.randomUUID().slice(0, 8)}`)
    }
    return readFileSync(named, 'utf8').trim()
  }
  const line = createHubLine({
    raw,
    self,
    call: (host, method, params) => (client ? client.call(host, method, params) : Promise.reject(new Error('no hub'))),
    members: () => client?.hosts().map((h) => ({ name: h.name, connected: h.connected })) ?? [],
    log,
    lines,
  })
  const members = () => (existsSync(config) ? [...blocks(readFileSync(config, 'utf8')).keys()] : [])
  const disconnect = () => {
    client?.hosts().forEach((h) => void client!.removeHost(h.name))
    client = null
  }
  const connect = () => {
    disconnect()
    const names = members()
    client = names.length ? createClient(names, { read: trackers }, log, { config, ...(run && { mcp: run }) }) : null
  }
  let made: Promise<string> | undefined // single-flight: two sets at once make one key
  const pub = () =>
    (made ??= (async () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (!existsSync(key)) {
        const r = await runFile(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'duckdock-hub', '-f', key], {
          timeoutMs: 15_000,
        })
        if (r.code !== 0) throw new Error(`ssh-keygen failed: ${r.stderr.trim()}`)
      }
      return readFileSync(`${key}.pub`, 'utf8').trim()
    })().catch((e) => ((made = undefined), Promise.reject(e))))
  const block = (raw: string) => {
    const bad = raw.split('\n').find((l) => kv(l) && !KEYS.has(kv(l)!.key))
    if (bad) throw new Error(`member ${aliasOf(raw)}: ${bad.trim()} is not allowed`)
    return [
      raw,
      `  IdentityFile "${key}"`,
      '  IdentitiesOnly yes',
      '  StrictHostKeyChecking yes',
      `  UserKnownHostsFile "${join(dir, 'known_hosts')}"`,
    ].join('\n')
  }

  connect()
  return {
    async set(p: Params<'hub.set'>) {
      const seen = new Set<string>()
      for (const m of p.members) {
        const a = aliasOf(m.block)
        if (seen.has(a)) throw new Error(`member ${a} appears twice`)
        seen.add(a)
      }
      const text = p.members.map((m) => block(m.block)).join('\n\n')
      const k = await pub()
      const kept = new Set(p.members.map((m) => aliasOf(m.block)))
      await Promise.all(
        (client?.hosts() ?? [])
          .filter((h) => h.connected && !kept.has(h.name))
          .map((h) => client!.call(h.name, 'hub.leave', { hub: self() }).catch(() => {})),
      )
      writeFileSync(join(dir, 'known_hosts'), p.members.map((m) => m.known.trim() + '\n').join(''), { mode: 0o600 })
      writeFileSync(config, text && text + '\n', { mode: 0o600 })
      connect()
      // Its members taken now, those on line within JOIN_MS (one whose connection failed is not waited for): a take
      // never outlives this call (hubJoins).
      for (const end = Date.now() + JOIN_MS; Date.now() < end; await Bun.sleep(200))
        if (client?.hosts().every((h) => h.connected || h.error)) break
      return { key: k, joined: kept.size ? await line.take([...kept]) : [] }
    },
    members: () =>
      client?.hosts().map((h) => ({ name: h.name, connected: h.connected, ...(h.error && { error: h.error }) })) ?? [],
    // tracker.sync here: the members' offers follow.
    trackersChanged: () => client?.trackersChanged?.(),
    tick: () => (client ? line.tick() : Promise.resolve()),
    enqueue: line.enqueue,
    move: line.move,
    lines: line.lines,
    stop: disconnect,
  }
}

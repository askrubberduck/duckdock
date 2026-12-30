// A kit made from this host's own files (protocol.ts kit.capturable, kit.capture): what an agent's dirs here offer, and
// the .ddkit of what is picked. It reads the dirs alone: no kit placed here is asked.
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { join } from 'node:path'

import { AGENT_TRAITS, type AgentTraits } from '../../agents.ts'
import { encodeKit, KIT_LIMITS, type KitFiles, kitOf, manifestToml, partName, scanKit } from '../../kits/kit.ts'
import { envOver } from '../../lib/env-over.ts'
import { agentHome, userHome } from '../../node/proc.ts'
import { type AgentKind, type BlobInfo, type HostSettings, type Params, SECRET_ONLY } from '../../protocol.ts'
import type { Marketplaces } from '../marketplaces.ts'

// An agent's dir as its chats get it: its own under their $HOME, else its home (node/proc.ts agentHome).
export const kitRoot = (a: AgentKind, h: HostSettings) => {
  const t: AgentTraits = AGENT_TRAITS[a],
    env = envOver({ process: process.env, host: h, agent: a })
  return t.kit?.dir ? join(userHome(env), t.kit.dir) : agentHome(a, env)
}

export function createKitCapture(o: {
  host: () => HostSettings
  hold: (b: Buffer) => Promise<BlobInfo> // bytes as a blob for the client to read
  secrets: () => string[] // what the key scan looks for
  pluginSkills: Marketplaces['pluginSkills'] // a marketplace plugin's skills' dirs, for the skills taken from it
}) {
  return {
    // What a capture may take from an agent's dirs here: its skills (a dir with SKILL.md), agents and commands (.md).
    capturable: (p: Params<'kit.capturable'>) => {
      const h = o.host(),
        k: NonNullable<AgentTraits['kit']> = AGENT_TRAITS[p.agent].kit!,
        root = kitRoot(p.agent, h)
      // what a kit can hold only: no link, a name in the contract (a linked skill, a name with a space: left out)
      const ls = (part: string | undefined, ok: (n: string, st: Stats) => boolean) => {
        if (!part) return []
        try {
          return readdirSync(join(root, part))
            .filter((n) => {
              const st = lstatSync(join(root, part, n))
              return !st.isSymbolicLink() && ok(n, st)
            })
            .toSorted()
        } catch {
          return []
        }
      }
      const md = (n: string, st: Stats) => st.isFile() && n.endsWith('.md') && partName(n.slice(0, -3))
      return {
        dir: root,
        skills: ls(k.skills, (n, st) => {
          try {
            return st.isDirectory() && partName(n) && lstatSync(join(root, k.skills, n, 'SKILL.md')).isFile()
          } catch {
            return false
          }
        }),
        agents: ls(k.agents, md).map((n) => n.slice(0, -3)),
        commands: ls(k.commands, md).map((n) => n.slice(0, -3)),
        // the host's MCP servers a kit can carry: their env names secrets only (a kit carries no value)
        mcp: Object.entries(h.mcp ?? {})
          .filter(([, d]) => Object.values(d.env ?? {}).every((v) => SECRET_ONLY.test(v)))
          .map(([n]) => n),
      }
    },
    // A kit of what is picked, as kit pack would make it from a folder, a marketplace plugin's skills too (market); a
    // key in it refuses it.
    capture: async (p: Params<'kit.capture'>) => {
      const h = o.host(),
        k: NonNullable<AgentTraits['kit']> = AGENT_TRAITS[p.agent].kit!,
        root = kitRoot(p.agent, h)
      const files: KitFiles = new Map()
      let bytes = 0
      const add = (rel: string, abs: string) => {
        const st = lstatSync(abs)
        if ((bytes += st.size) > KIT_LIMITS.bytes || files.size > KIT_LIMITS.entries)
          throw new Error(`a kit holds at most ${KIT_LIMITS.bytes >> 20} MB in ${KIT_LIMITS.entries} files`)
        if (st.isSymbolicLink()) throw new Error(`${abs} is a link: a kit holds regular files only`)
        if (st.isFile()) files.set(rel, { data: readFileSync(abs), x: (st.mode & 0o111) !== 0 })
        else if (st.isDirectory())
          for (const n of readdirSync(abs)) if (!n.startsWith('.')) add(`${rel}/${n}`, join(abs, n))
      }
      const market = p.market ?? []
      for (const n of [...p.skills, ...p.subagents, ...p.commands, ...market.flatMap((m) => m.skills)])
        if (!partName(n)) throw new Error(`${JSON.stringify(n)} is no skill, agent or command name`)
      for (const s of p.skills) add(`skills/${s}`, join(root, k.skills, s))
      for (const m of market) {
        const dirs = await o.pluginSkills(p.agent, m.marketplace, m.source, m.plugin, m.skills)
        m.skills.forEach((s, i) => add(`skills/${s}`, dirs[i]!))
      }
      for (const a of p.subagents) if (k.agents) add(`agents/${a}.md`, join(root, k.agents, `${a}.md`))
      for (const c of p.commands) if (k.commands) add(`commands/${c}.md`, join(root, k.commands, `${c}.md`))
      const servers = (p.mcp ?? []).map((n) => {
        const d = h.mcp?.[n]
        if (!d) throw new Error(`no MCP server ${n} on this host`)
        if (!Object.values(d.env ?? {}).every((v) => SECRET_ONLY.test(v)))
          throw new Error(`MCP server ${n}: its env holds a value; a kit carries secrets by name only`)
        return [n, d] as const
      })
      const secrets = [...new Set(servers.flatMap(([, d]) => Object.values(d.env ?? {}).map((v) => v.slice(9, -1))))]
      const toml = manifestToml({
        name: p.name,
        ...(p.title && { title: p.title }),
        ...(p.description && { description: p.description }),
        agents: p.agents ?? [p.agent],
        ...(secrets.length && { secrets }),
        ...(servers.length && {
          mcp: Object.fromEntries(
            servers.map(([n, d]) => [n, { command: d.command, args: d.args, repos: d.repos, env: d.env }]),
          ),
        }),
      })
      files.set('kit.toml', { data: new TextEncoder().encode(toml), x: false })
      const kit = kitOf(files) // the contract's checks: paths, sizes, each skill's SKILL.md
      const found = scanKit(kit.files, o.secrets())
      if (found.length)
        throw new Error(`what looks like a key is in it: ${found.slice(0, 5).join(', ')}; take it out first`)
      return o.hold(Buffer.from(encodeKit(kit.files)))
    },
  }
}

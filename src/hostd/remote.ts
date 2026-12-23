// Remote Control: a Claude chat (AGENT_TRAITS remote) mirrored to a claude.ai code session (claude.ai/code/<id>), both
// ways, through the Agent SDK's bridge (alpha: package.json pins its exact version). The claude.ai login is read here, on the host, each time
// it is needed (the claude CLI refreshes it); it never leaves hostd. The mirror carries duckdock's own events, already
// redacted as clients get them: text, thinking, tool calls with their (capped) output, subagent steps and shell runs,
// the chat's history first when Remote goes on. What comes back goes through the chat's own paths: messages (and
// their images) as session.send, approval answers as session.approve, an interrupt as session.interrupt, a model as
// session.configure, a title as session.rename. A permission mode is refused: duckdock sets one when a chat is made.
import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { homedir, hostname, userInfo } from 'node:os'
import { join } from 'node:path'

import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { BridgeSessionHandle } from '@anthropic-ai/claude-agent-sdk/bridge'

import { AGENT_TRAITS, REMOTE_CLAUDE_ONLY, remoteCheck } from '../agents.ts'
import { envOver } from '../env-over.ts'
import { claudeCredentials } from '../external-auth-schema.ts'
import { claudeAiContent } from '../external-schema.ts'
import { sha256 } from '../kit.ts'
import {
  type AgentKind,
  type HostSettings,
  type ApprovalDecision,
  type ImageInput,
  type Params,
  type Session,
  type SessionEvent,
  type SessionId,
  type WorkspaceId,
  usesSecret,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import type { Db } from './db.ts'
import { agentHome } from './proc.ts'

const BASE = 'https://api.anthropic.com'

// The env an agent's chats get, as far as its home goes (dock.env names no home: none of it for one).
export const envOf = (
  s: HostSettings,
  a: AgentKind,
  shared: Record<string, string> = {},
): Record<string, string | undefined> => envOver({ process: process.env, shared, host: s, agent: a })
// The agent's home-dir override as its chats get it (envOf); a ${secret:…} one is skipped. undefined: none, its
// default home.
export const homeOverride = (s: HostSettings, a: AgentKind): string | undefined => {
  const v = envOf(s, a)[AGENT_TRAITS[a].homeEnv]
  return v && !usesSecret(v) ? v : undefined
}

// The keychain service Claude Code keeps its login under (2.1.330, its m8): CLAUDE_SECURESTORAGE_CONFIG_DIR, when
// defined, decides: empty, the plain name; else suffixed by its hash. Else the plain name without a CLAUDE_CONFIG_DIR,
// suffixed by the home's hash with one. The suffix: "-" and the first 8 hex of sha256 over the dir as given, NFC.
export function keychainService(env: Record<string, string | undefined>, home: string) {
  const e = env.CLAUDE_SECURESTORAGE_CONFIG_DIR,
    plain = e !== undefined ? !e : !env.CLAUDE_CONFIG_DIR
  const dir = (e !== undefined ? e : home).normalize('NFC')
  return `Claude Code-credentials${plain ? '' : `-${sha256(dir).slice(0, 8)}`}`
}
// The claude login's sources for the host's chats: their home and its keychain service.
const claudeLogin = (s: HostSettings, shared: Record<string, string>) => {
  const home = agentHome('claude', envOf(s, 'claude'))
  return { home, service: keychainService(envOf(s, 'claude', shared), home) }
}

// The claude.ai login as `claude` keeps it: macOS keychain (service: keychainService; the account picks the right one
// of two items), else the home's .credentials.json. null: none.
async function claudeToken(home: string, service: string): Promise<string | null> {
  let raw = ''
  if (process.platform === 'darwin') {
    const p = Bun.spawn(
      ['security', 'find-generic-password', '-a', process.env.USER || userInfo().username, '-s', service, '-w'],
      { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' },
    )
    const timer = setTimeout(() => p.kill(), 10_000) // a keychain that asks the user would wait forever
    raw = await new Response(p.stdout).text()
    clearTimeout(timer)
  }
  try {
    raw ||= readFileSync(join(home, '.credentials.json'), 'utf8')
    return parse(claudeCredentials, JSON.parse(raw), 'claude login').claudeAiOauth?.accessToken || null
  } catch {
    return null
  }
}

// Mutable for tests: the bridge SDK and the login.
export const remoteDeps = {
  bridge: () =>
    import('@anthropic-ai/claude-agent-sdk/bridge') as Promise<
      Pick<
        typeof import('@anthropic-ai/claude-agent-sdk/bridge'),
        'createCodeSession' | 'fetchRemoteCredentials' | 'attachBridgeSession'
      >
    >,
  token: claudeToken,
  // Where the login lives, as stat keys: a logout or another account's login moves one, and the login is read again.
  loginKey: (home: string) =>
    [join(homedir(), 'Library', 'Keychains', 'login.keychain-db'), join(home, '.credentials.json')]
      .map((p) => {
        try {
          const s = statSync(p)
          return `${s.mtimeMs}:${s.size}:${s.ino}`
        } catch {
          return '-'
        }
      })
      .join(),
  timeoutMs: 15_000,
  renewIn: (expiresInS: number) => Math.max(60, expiresInS - 300) * 1000, // the SDK's expires_in is in seconds
  quickClose: 60_000, // a bridge that closes this soon after attaching is not re-attached again
  backfill: 1000, // events of the chat's history sent when Remote goes on, the latest
}

// What remote needs of the chat (sessions.ts).
interface Chat {
  send(p: Params<'session.send'>): Promise<unknown>
  approve(p: Params<'session.approve'>): Promise<unknown>
  interrupt(p: Params<'session.interrupt'>): Promise<unknown>
  configure(p: Params<'session.configure'>): Promise<unknown>
  rename(p: Params<'session.rename'>): unknown
  events(p: Params<'session.events'>): SessionEvent[]
  pending(id: SessionId): Extract<SessionEvent, { type: 'approval_request' }>[]
  redactFor<T>(id: SessionId, v: T): T
  note(id: SessionId, message: string): void
  changed(id: SessionId): Session
}
interface Mirror {
  cse: string
  h?: BridgeSessionHandle
  closing?: boolean
  echo: object[] // messages from claude.ai being sent, in order: their user events are not mirrored back
  answered: Set<string> // approvals answered on claude.ai: no cancel goes back for them
  always: Set<string> // pending approvals that offer "always"
  refresh?: Timer
  attachedAt: number
  again?: boolean // attached after a close: closing quickly once more turns Remote off
}

// Only duckdock's own words reach the chat: an SDK exception or a server's text may quote the login token.
// login: no login, or claude.ai wants a fresh one; anything else may pass (a host offline, claude.ai down).
class RemoteError extends Error {
  constructor(
    message: string,
    readonly login = false,
  ) {
    super(message)
  }
}
const why = (e: unknown) => (e instanceof RemoteError ? e.message : 'the claude.ai connection failed')

const obj = (v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : { input: v }
// An event as the SDK messages claude.ai renders (a tool call as tool_use, its result as tool_result; a shell run as a
// Bash call), on its subagent's thread when it has one; none for what has no message (turns, approvals…).
function messages(e: SessionEvent, cse: string): SDKMessage[] {
  const parent = ('parent' in e && e.parent) || null
  const base = { parent_tool_use_id: parent, uuid: randomUUID(), session_id: cse }
  const said = (content: unknown[]) => ({
    ...base,
    type: 'assistant',
    message: {
      id: `msg_${randomUUID()}`,
      type: 'message',
      role: 'assistant',
      model: 'duckdock',
      content,
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  })
  const user = (content: unknown) => ({ ...base, type: 'user', message: { role: 'user', content } })
  const result = (id: string, output: string, isError: boolean) =>
    user([{ type: 'tool_result', tool_use_id: id, content: output, is_error: isError }])
  const m =
    e.type === 'user'
      ? user(e.text)
      : e.type === 'assistant_text'
        ? said([{ type: 'text', text: e.text }])
        : e.type === 'thinking'
          ? said([{ type: 'thinking', thinking: e.text, signature: '' }])
          : e.type === 'tool_call'
            ? said([{ type: 'tool_use', id: e.id, name: e.name, input: obj(e.input) }])
            : e.type === 'tool_result'
              ? result(e.id, e.output, e.isError)
              : e.type === 'shell'
                ? said([{ type: 'tool_use', id: `shell-${e.id}`, name: 'Bash', input: { command: e.command } }])
                : e.type === 'shell_end'
                  ? result(
                      `shell-${e.id}`,
                      `${e.output}${e.exitCode === 0 ? '' : `\n[exit ${e.exitCode ?? 'killed'}]`}`,
                      e.exitCode !== 0,
                    )
                  : e.type === 'error'
                    ? said([{ type: 'text', text: `⚠ ${e.message}` }])
                    : null
  return m ? [m as unknown as SDKMessage] : []
}
const verdict = (p: Promise<unknown>) =>
  p.then(
    () => ({ ok: true as const }),
    (e: Error) => ({ ok: false as const, error: e.message }),
  )

// shared: dock.env as it runs here.
export function createRemote(db: Db, chat: Chat, shared: () => Record<string, string>) {
  const mirrors = new Map<SessionId, Mirror>()
  // Enables still creating their claude.ai session; off: hostd stops or the chat goes meanwhile, so nothing attaches.
  const enabling = new Map<SessionId, { off?: boolean }>()

  // A bridge call with the login: the one last read, kept while its sources' stat keys stay (a read spawns `security`)
  // and till claude.ai rejects it; a rejected one is read again and retried once (the CLI may have refreshed it).
  let login: { token: string; key: string } | null = null
  async function withLogin<T>(f: (token: string) => Promise<T>): Promise<Exclude<T, { reason: 'oauth_rejected' }>> {
    for (let i = 0; i < 2; i++) {
      const { home, service } = claudeLogin(db.settings('host'), shared()),
        key = `${home}\n${service}\n${remoteDeps.loginKey(home)}` // another home or item is another login
      let token = i === 0 && login?.key === key ? login.token : null
      if (!token) {
        token = await remoteDeps.token(home, service)
        login = token ? { token, key } : null
      }
      if (!token) break
      const r = await f(token)
      if (!(r && typeof r === 'object' && (r as { reason?: unknown }).reason === 'oauth_rejected'))
        return r as Exclude<T, { reason: 'oauth_rejected' }>
      login = null
    }
    throw new RemoteError(`log in to claude.ai on ${hostname()} (run \`claude\`, then /login)`, true)
  }
  async function mint(cse: string) {
    const b = await remoteDeps.bridge()
    const c = await withLogin((t) => b.fetchRemoteCredentials(cse, BASE, t, remoteDeps.timeoutMs))
    if (!c) throw new RemoteError('claude.ai did not answer; try again')
    if ('terminal' in c) {
      if (c.reason === 'untrusted_device' || c.reason === 'session_stale_relogin') {
        login = null
        throw new RemoteError(
          `claude.ai wants a fresh login on ${hostname()} (${c.reason}): run \`claude\`, then /login`,
          true,
        )
      }
      throw new RemoteError(`claude.ai refused (${c.reason}${'status' in c ? ` ${c.status}` : ''})`)
    }
    return c
  }

  function save(id: SessionId, m: Mirror) {
    if (db.has(id) && m.h) db.setRemote(id, { id: m.cse, seq: m.h.getSequenceNum() })
  }
  // A failure the user must see: said in the chat, and Remote goes off.
  function fail(id: SessionId, e: unknown) {
    if (!db.has(id)) return
    close(id) // first: the line below is not for claude.ai
    db.setRemote(id, null)
    chat.note(id, `Remote Control: ${why(e)}`)
    chat.changed(id)
  }
  // An agent without Remote Control (Codex's, Grok's): its chat's mirror ends, said in the chat.
  function endOther(id: SessionId) {
    const s = db.get(id)
    if (!s?.remote || AGENT_TRAITS[s.agent].remote) return false
    fail(id, new RemoteError(REMOTE_CLAUDE_ONLY))
    return true
  }
  function close(id: SessionId) {
    const e = enabling.get(id)
    if (e) e.off = true
    unmirror(id)
  }
  function unmirror(id: SessionId) {
    const m = mirrors.get(id)
    mirrors.delete(id)
    if (!m) return
    m.closing = true
    clearTimeout(m.refresh)
    m.h?.close()
  }

  // The worker token lasts hours: a fresh one before it ends, on the same transport.
  function renew(id: SessionId, m: Mirror, expiresIn: number) {
    m.refresh = setTimeout(async () => {
      try {
        const c = await mint(m.cse)
        if (m.closing) return
        await m.h!.reconnectTransport({
          ingressToken: c.worker_jwt,
          apiBaseUrl: c.api_base_url,
          epoch: c.worker_epoch,
        })
        renew(id, m, c.expires_in)
      } catch (e) {
        login = null // a renew that failed reads the login again
        if (!m.closing) fail(id, e)
      }
    }, remoteDeps.renewIn(expiresIn))
    m.refresh.unref?.()
  }

  // history: the chat's so far first, as session.events gives it (redacted with today's secrets).
  async function attach(id: SessionId, cse: string, seq: number, again = false, history = false) {
    unmirror(id)
    const m: Mirror = { cse, echo: [], answered: new Set(), always: new Set(), attachedAt: Date.now(), again }
    mirrors.set(id, m) // before the awaits: an off meanwhile closes it
    try {
      const b = await remoteDeps.bridge()
      const c = await mint(cse)
      if (m.closing) return
      const h = await b.attachBridgeSession({
        sessionId: cse,
        ingressToken: c.worker_jwt,
        apiBaseUrl: c.api_base_url,
        epoch: c.worker_epoch,
        ...(seq && { initialSequenceNum: seq }),
        // A frame of an unexpected shape is said in the chat: a rejection here would be unhandled (hostd exits on one).
        onInboundMessage: async (msg) => {
          try {
            if (msg?.type !== 'user' || m.closing) return
            const parsed = claudeAiContent.safeParse(msg.message?.content)
            const content = parsed.success ? parsed.data : []
            const blocks = typeof content === 'string' ? [] : content
            const text =
              typeof content === 'string'
                ? content
                : blocks.flatMap((x) => (x?.type === 'text' ? [x.text] : [])).join('\n')
            const images = blocks.flatMap((x): ImageInput[] =>
              x?.type === 'image' ? [{ mime: x.source.media_type, data: x.source.data }] : [],
            )
            if (!text.trim() && !images.length)
              return void (
                !parsed.success && chat.note(id, 'Remote Control: a message from claude.ai could not be read')
              )
            const mine = {}
            m.echo.push(mine)
            await chat
              .send({ session: id, text, ...(images.length && { images }) })
              .catch((e: Error) =>
                chat.note(id, `Remote Control: the message from claude.ai was not sent: ${e.message}`),
              )
            const i = m.echo.indexOf(mine) // still there: the send failed before its user event
            if (i >= 0) m.echo.splice(i, 1)
            save(id, m)
          } catch {
            chat.note(id, 'Remote Control: a message from claude.ai could not be read')
          }
        },
        onPermissionResponse: (res) => {
          const r = res?.response
          if (r?.subtype !== 'success' || typeof r.request_id !== 'string' || m.closing) return
          // "always" only where the agent offers it, as a client's: claude.ai says it with permissions to add.
          const wider =
            Array.isArray(r.response?.updatedPermissions) && (r.response.updatedPermissions as unknown[]).length > 0
          const decision: ApprovalDecision =
            r.response?.behavior !== 'allow' ? 'deny' : wider && m.always.has(r.request_id) ? 'always' : 'allow'
          m.answered.add(r.request_id)
          chat
            .approve({ session: id, id: r.request_id, decision })
            .catch(
              (e: Error) => (
                m.answered.delete(r.request_id),
                chat.note(id, `Remote Control: the answer from claude.ai was not taken: ${e.message}`)
              ),
            )
        },
        onInterrupt: () => void chat.interrupt({ session: id }).catch(() => {}),
        onSetModel: (model) =>
          verdict(chat.configure({ session: id, model: model ?? null })).then((v) =>
            v.ok ? v : { ok: false, error: chat.redactFor(id, v.error) },
          ),
        onSetPermissionMode: () => ({ ok: false, error: "duckdock sets a chat's permission when the chat is made" }),
        onRenameSession: (title) => {
          try {
            chat.rename({ session: id, title })
            return { ok: true }
          } catch (e) {
            return { ok: false, error: chat.redactFor(id, (e as Error).message) }
          }
        },
        // Transient drops retry inside the bridge; this one is for good. A re-attach (fresh credentials), unless this
        // attach was itself a quick re-attach, or closed quickly for a reason other than its credentials (401, 4094).
        onClose: (code) => {
          if (m.closing || mirrors.get(id) !== m) return
          save(id, m)
          close(id)
          const quick = Date.now() - m.attachedAt < remoteDeps.quickClose
          if (quick && (m.again || (code !== 401 && code !== 4094)))
            return fail(
              id,
              new RemoteError(`the claude.ai connection closed (${typeof code === 'number' ? code : '?'})`),
            )
          attach(id, cse, db.remote(id)?.seq ?? 0, quick).catch((e) => fail(id, e))
        },
      })
      if (m.closing) return void h.close() // turned off while attaching
      if (history)
        for (const e of chat.events({ session: id, since: 0, limit: remoteDeps.backfill }))
          for (const x of messages(e, cse)) h.write(x)
      for (const e of chat.pending(id)) ask(m, h, e) // still waiting: answerable there too (resolved ones are not asked)
      m.h = h // same tick as the history: live events follow it
      renew(id, m, c.expires_in)
    } catch (e) {
      if (!m.closing && mirrors.get(id) === m) throw e // an attach turned off or replaced meanwhile fails no newer one
    }
  }

  // An approval as a claude.ai prompt; an "always" offered as a session rule suggestion (its "don't ask again").
  function ask(m: Mirror, h: BridgeSessionHandle, e: Extract<SessionEvent, { type: 'approval_request' }>) {
    if (e.always) m.always.add(e.id)
    h.sendControlRequest({
      type: 'control_request',
      request_id: e.id,
      request: {
        subtype: 'can_use_tool',
        tool_name: e.tool,
        input: obj(e.input),
        tool_use_id: e.id,
        ...(e.always
          ? {
              description: e.always,
              permission_suggestions: [
                { type: 'addRules', rules: [{ toolName: e.tool }], behavior: 'allow', destination: 'session' },
              ],
            }
          : { suppress_always_allow_rule: true }),
      },
    })
    h.reportState('requires_action')
  }

  return {
    async set(p: Params<'session.remote'>): Promise<Session> {
      const s = chat.changed(p.session)
      if (!p.on) {
        // wins over an enable in flight: close marks it off
        close(s.id)
        db.setRemote(s.id, null)
        return chat.changed(s.id)
      }
      remoteCheck(s.agent, p)
      if (enabling.has(s.id)) throw new Error('Remote Control is still being switched on; try again')
      if (db.remote(s.id)) return s
      if (s.workspace.archivedAt) throw new Error(`workspace ${s.workspace.name} is archived; restore it first`)
      if (s.archivedAt) throw new Error(`chat ${s.title} is archived; restore it first`)
      const pending: { off?: boolean } = {}
      enabling.set(s.id, pending)
      try {
        const b = await remoteDeps.bridge()
        const meta = chat.redactFor(s.id, { title: s.title, dir: s.workspace.dir })
        const cse = await withLogin((t) =>
          b.createCodeSession(BASE, t, meta.title, remoteDeps.timeoutMs, undefined, undefined, meta.dir),
        )
        if (pending.off || !db.has(s.id)) throw new Error('gone') // ponytail: the claude.ai session made is left there
        if (!AGENT_TRAITS[db.get(s.id)!.agent].remote) throw new RemoteError(REMOTE_CLAUDE_ONLY) // switched meanwhile
        if (!cse) throw new RemoteError('claude.ai did not answer; try again')
        if (typeof cse !== 'string')
          throw new RemoteError(`claude.ai refused the session (${cse.reason}, HTTP ${cse.status})`)
        db.setRemote(s.id, { id: cse, seq: 0 })
        await attach(s.id, cse, 0, false, true)
      } catch (e) {
        if (!pending.off) fail(s.id, e)
      } finally {
        enabling.delete(s.id)
      }
      return chat.changed(s.id)
    },

    // Every event as clients get it (redacted where it was stored).
    event(ev: SessionEvent) {
      const m = mirrors.get(ev.session)
      if (!m?.h) return
      const e = chat.redactFor(ev.session, ev) // again with today's secrets, as session.events does
      const h = m.h
      switch (e.type) {
        case 'user':
          if (m.echo.shift()) return
          break
        case 'turn_start':
          return h.reportState('running')
        case 'turn_end':
          h.sendResult()
          h.reportState('idle')
          return save(e.session, m)
        case 'approval_request':
          return ask(m, h, e)
        // question and answered are not forwarded: claude.ai is answered in duckdock only
        case 'approval_resolved':
          m.always.delete(e.id)
          if (!m.answered.delete(e.id)) h.sendControlCancelRequest(e.id) // answered here: claude.ai drops its prompt
          return h.reportState('running')
      }
      for (const x of messages(e, m.cse)) h.write(x)
    },

    // hostd start: the chats Remote was on for, attached again from where they were.
    resume() {
      // ponytail: only a login problem turns Remote off here; anything else (offline, claude.ai down) keeps it on, says
      // so once, and the next hostd start (or off and on) tries again. No retry timer.
      for (const r of db.remotes()) {
        if (endOther(r.session)) continue // mirrored before 0.13.0
        attach(r.session, r.id, r.seq).catch((e) => {
          if (e instanceof RemoteError && e.login) return fail(r.session, e)
          unmirror(r.session)
          chat.note(
            r.session,
            `Remote Control: not reconnected (${why(e)}); the next hostd start tries again, or turn it off and on`,
          )
        })
      }
    },

    // A chat's row went out: its agent may have changed (session.configure).
    onSession: (s: Session) => void (s.remote && endOther(s.id)),
    // The chat was removed.
    drop: close,
    // Its workspace was archived: its agents stopped, and Remote goes off with them.
    archived(ws: WorkspaceId) {
      for (const r of db.remotes(true))
        if (r.workspace === ws) (close(r.session), db.setRemote(r.session, null), chat.changed(r.session))
      for (const [id] of enabling) if (db.get(id)?.workspace.id === ws) close(id)
    },

    // hostd stop: Remote stays on, to re-attach at the next start.
    async stopAll() {
      for (const e of enabling.values()) e.off = true
      await Promise.all(
        [...mirrors].map(async ([id, m]) => {
          save(id, m)
          m.closing = true
          await Promise.race([m.h?.flush(), Bun.sleep(2000)]).catch(() => {})
          close(id)
        }),
      )
    },
  }
}

export type Remote = ReturnType<typeof createRemote>

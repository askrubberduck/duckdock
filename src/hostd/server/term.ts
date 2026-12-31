// hostd's handlers of the terminals that a chat's agent uses (server/server.ts): the human gives one (term.give), and the
// MCP tools term_*. The terminals themselves are hostd/terms.ts'.
import { planning } from '../../agents.ts'
import { denial } from '../../lib/rules.ts'
import {
  type AgentTerm,
  HostError,
  type HostTerm,
  type ScreenAgents,
  type Session,
  type SessionId,
  TERM_READ_MAX,
  TERM_WAIT_MAX,
} from '../../protocol.ts'
import type { PermissionRule } from '../../schema/settings.ts'
import { boxTermOf, type createBoxTerms } from '../box-terms.ts'
import type { End } from '../splice.ts'
import { termForget, termStarts, termTyped, termVerdict } from '../term-rules.ts'
import { hostTerms, termGive, termOpen, termRename, termText, termType } from '../terms.ts'
import type { Sock } from './connections.ts'
import type { Handlers } from './requests.ts'

const TEXT_MAX = 40_000, // characters of one answer: about 10k tokens
  OWN_MAX = 8, // terminals one chat keeps open
  LOOK_MS = 500 // between two looks of a wait

export const termHandlers = (o: {
  agents: () => ScreenAgents
  caller: (token: string) => Session
  chat: (id: SessionId) => Session | null | undefined
  reads: (s: Session) => boolean // a chat that changes nothing
  rules: (s: Session) => PermissionRule[] // its project's command rules
  ask: (s: Session, input: unknown) => Promise<string | undefined> // the human's answer to a term_send (sessions hostAsk)
  boxed: (s: Session) => { sandbox: boolean; key: string } | undefined // its commands run in a container
  boxes: ReturnType<typeof createBoxTerms>
  raw: (s: Sock) => End
  dir: (s: Session) => string // its workspace's folder, for a new terminal
  clean: <T>(s: Session, v: T) => T // the secrets go out
  watch: () => void // what their programs say is heard
  changed: () => void // the clients read the list again
}) => {
  const off = () =>
    o.agents() === 'off'
      ? 'agents have no access to the terminals on this host: the human allows it in Settings, Permissions'
      : undefined
  const mayAct = (s: Session) =>
    off()
    ?? (o.reads(s)
      ? 'a chat that only reads does not type in a terminal'
      : o.agents() === 'look'
        ? 'agents only look at the terminals on this host: the human allows more in Settings, Permissions'
        : undefined)
  const refuse = (why: string | undefined) => {
    if (why) throw new HostError('refused', why)
  }
  const looker = (token: string) => {
    const s = o.caller(token)
    refuse(off())
    return s
  }
  const actor = (token: string) => {
    const s = o.caller(token)
    refuse(mayAct(s))
    if (planning(s)) refuse('this chat is in plan mode: it only looks at the terminals. Put the command in the plan')
    return s
  }
  // A chat whose commands run in a container finds its own terminals there alone: one of the host is the way out.
  // The one of its choice now: one of the choice before may reach more.
  const its = (s: Session, x: HostTerm) => {
    const box = o.boxed(s),
      at = boxTermOf(x.id!)
    return !box || (at?.chat.id === s.id && at.key === box.key)
  }
  const termsOf = async (s: Session) =>
    (await hostTerms(new Set([s.workspace.id]))).terms.filter((x) => x.workspace === s.workspace.id && its(s, x))
  const find = async (s: Session, id: string) => {
    const x = (await termsOf(s)).find((y) => y.id === id)
    if (!x) throw new HostError('absent', 'no such terminal in this workspace: it ended, or it moved. See term_list')
    return x
  }
  const shown = (s: Session, x: HostTerm): AgentTerm =>
    o.clean(s, {
      id: x.id!,
      name: x.label ?? x.name,
      busy: x.busy,
      mine: x.agent === s.id,
      ...(x.status && { status: x.status }),
      ...(x.dir && { dir: x.dir }),
    })
  // Cut after the secrets went out: half of one would stay.
  const textOf = async (s: Session, x: HostTerm, lines = 100) => {
    const all = o
      .clean(s, await termText(x, TERM_READ_MAX))
      .split('\n')
      .slice(-lines)
    let size = 0
    const from = all.findLastIndex((l) => (size += l.length + 1) > TEXT_MAX)
    return all.slice(from + 1).join('\n')
  }
  return {
    'term.box': (p, s) => o.boxes.attach(p, () => o.raw(s)),
    'term.give': async (p) => {
      const x = (await hostTerms(new Set([p.workspace]))).terms.find((y) => y.workspace === p.workspace && y.n === p.n)
      if (p.session !== undefined) {
        const s = o.chat(p.session)
        if (!s || s.workspace.id !== p.workspace) throw new HostError('refused', 'no such chat in this workspace')
        refuse(mayAct(s))
        if (x && !its(s, x))
          refuse('the commands of that chat run in a container: it gets only a terminal that it opened there itself')
      }
      if (x?.id) termForget(x.id) // what the human left on its line is not the agent's
      const r = await termGive(p)
      o.changed()
      return r
    },
    'term.agent_list': async ({ token }) => {
      const s = looker(token)
      return { terms: (await termsOf(s)).map((x) => shown(s, x)) }
    },
    'term.agent_open': async ({ token, name }) => {
      const s = actor(token),
        workspace = s.workspace.id
      if ((await termsOf(s)).filter((x) => x.agent === s.id).length >= OWN_MAX)
        refuse(`this chat has ${OWN_MAX} terminals: use one of them again, or ask the human to end one`)
      const box = o.boxed(s),
        begun = box && o.boxes.begin(s, box)
      const { n, id } = await termOpen({ workspace }, begun?.dir ?? o.dir(s), begun?.cmd)
      begun?.done(id)
      await termGive({ workspace, n, session: s.id })
      if (name) await termRename({ workspace, n, label: name })
      o.watch()
      o.changed()
      return shown(s, await find(s, id))
    },
    'term.agent_send': async ({ token, description, terminal, text = '', keys = [] }) => {
      const typed = { terminal, text, keys }
      if (!text && !keys.length) throw new Error('nothing to type: give text, keys or both')
      const taken = 'the human has this terminal: they give it to you in the menu of its tab. term_open starts your own'
      const look = async () => {
        const s = actor(token),
          x = await find(s, terminal),
          v = termVerdict(o.rules(s), typed)
        if (x.agent !== s.id) refuse(taken)
        if (v?.decision === 'deny') refuse(denial(v.rule))
        return { s, x, asks: v?.decision === 'ask' && v }
      }
      let { s, x, asks } = await look()
      if (asks) {
        const { command } = asks // the line's start too: this call may type its end alone
        refuse(await o.ask(s, o.clean(s, { description, ...typed, ...(command && { command }) })))
        ;({ s, x } = await look()) // the human's answer may have taken long
      }
      const fresh = termStarts(typed) ? await boxTermOf(terminal)?.fill?.() : undefined
      termTyped(typed)
      if (await termType(x, s.id, text, keys)) return fresh === false ? { old: true } : {}
      termForget(terminal)
      refuse(taken)
      return {}
    },
    'term.agent_read': async ({ token, terminal, lines }) => {
      const s = looker(token),
        x = await find(s, terminal)
      return { term: shown(s, x), text: await textOf(s, x, lines) }
    },
    // idle: its shell stood at the prompt for two looks: a command sent a moment ago may not have begun at the first.
    'term.agent_wait': async ({ token, terminal, text, seconds = TERM_WAIT_MAX, lines }) => {
      const until = Date.now() + seconds * 1000
      for (let rested = 0; ;) {
        await Bun.sleep(LOOK_MS)
        const s = looker(token), // its agent may be gone, or the setting off
          x = await find(s, terminal)
        rested = x.busy ? 0 : rested + 1
        const now = text === undefined ? undefined : await textOf(s, x, TERM_READ_MAX)
        const why =
          text !== undefined && now!.includes(text)
            ? 'text'
            : rested > 1 && text === undefined
              ? 'idle'
              : x.busy && x.status && x.status.state !== 'working'
                ? 'said'
                : Date.now() >= until
                  ? 'time'
                  : undefined
        if (why) return { term: shown(s, x), text: await textOf(s, x, lines), why } as const
      }
    },
  } satisfies Partial<Handlers>
}

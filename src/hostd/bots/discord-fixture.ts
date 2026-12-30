// Discord as a bot meets it: the REST API and the Gateway, in this process. A session that goes on gets its later events
// again; a thread exists once it is opened.
import { Duration } from '../../lib/time.ts'
import { discord } from '../../messengers/discord.ts'
import { until } from '../hostd-harness.ts'

type DiscordPost = { id: string; channel: string; body: any; edits: number }
export function fakeDiscord() {
  const was = { ...discord },
    posts: DiscordPost[] = [],
    said = new Map<string, any>(), // the human's messages
    threads = new Map<string, string>(), // their names
    logins: number[] = [], // the op of each: 2 a new session, 6 one that goes on
    log: { t: string; s: number; d: any }[] = []
  let n = 0,
    ws: Bun.ServerWebSocket<unknown> | undefined
  const id = () => String((BigInt(Date.now() - 1_420_070_400_000) << 22n) + BigInt(++n))
  const srv: Bun.Server<undefined> = Bun.serve({
    port: 0,
    async fetch(req, s): Promise<Response | undefined> {
      const url = new URL(req.url),
        [, a, b, c, d, e] = url.pathname.split('/')
      if (a === 'gateway' && !b) return s.upgrade(req) ? undefined : new Response('no', { status: 400 })
      if (req.headers.get('authorization') !== 'Bot bot') return Response.json({ message: '401' }, { status: 401 })
      const body: any = await req.json().catch(() => null)
      if (a === 'users') return Response.json({ id: 'BOT', username: 'quack' })
      if (a === 'gateway')
        return Response.json({ url: `ws://localhost:${srv.port}/gateway`, session_start_limit: { remaining: 1000 } })
      if (a === 'interactions') return new Response(null, { status: 204 })
      if (e === 'threads') {
        threads.set(d!, body.name)
        return Response.json({ id: d })
      }
      if (d && req.method === 'GET') return Response.json(said.get(d))
      if (!d && req.method === 'GET')
        return Response.json([...said.values()].filter((m) => m.channel_id === b).toReversed())
      if (d) {
        const x = posts.find((p) => p.id === d)!
        Object.assign(x, { body, edits: x.edits + 1 })
        return Response.json({ id: d })
      }
      if (c === 'messages' && !['DM', 'CDEV'].includes(b!) && !threads.has(b!))
        return Response.json({ code: 10003, message: 'Unknown Channel' }, { status: 404 })
      const x = { id: id(), channel: b!, body, edits: 0 }
      posts.push(x)
      return Response.json({ id: x.id })
    },
    websocket: {
      open(x) {
        ws = x
        x.send(JSON.stringify({ op: 10, d: { heartbeat_interval: Duration.Minute } }))
      },
      message(x, data) {
        const { op, d } = JSON.parse(String(data))
        if (op === 1) return void x.send(JSON.stringify({ op: 11 }))
        logins.push(op)
        if (d.token !== 'bot') return x.close(4004, 'Authentication failed.')
        if (op === 6) for (const e of log.filter((y) => y.s > d.seq)) x.send(JSON.stringify({ op: 0, ...e }))
        x.send(
          JSON.stringify(
            op === 6
              ? { op: 0, t: 'RESUMED', s: log.length, d: {} }
              : {
                  op: 0,
                  t: 'READY',
                  s: log.length,
                  d: {
                    session_id: 'S',
                    resume_gateway_url: `ws://localhost:${srv.port}/gateway`,
                    user: { id: 'BOT' },
                  },
                },
          ),
        )
      },
      close: (x) => void (ws === x && (ws = undefined)),
    },
  })
  discord.api = `http://localhost:${srv.port}`
  const push = (t: string, d: object) => {
    const e = { t, s: log.length + 1, d }
    log.push(e)
    ws?.send(JSON.stringify({ op: 0, ...e }))
  }
  return {
    posts,
    threads,
    logins,
    // In the bot's direct channel, or on a server: in a text channel, or in a thread. Its id.
    say(text: string, o: { user?: string; to?: string; at?: 'dev' | 'thread'; thread?: string } = {}) {
      const m = {
        id: id(),
        type: o.to ? 19 : 0,
        channel_id: o.thread ?? (o.at ? 'CDEV' : 'DM'),
        channel_type: o.thread ? 11 : o.at ? 0 : 1,
        ...(o.at && { guild_id: 'G' }),
        author: { id: o.user ?? 'ME' },
        content: o.at ? `<@BOT> ${text}` : text,
        mentions: o.at ? [{ id: 'BOT' }] : [],
        attachments: [],
        ...(o.to && { message_reference: { type: 0, message_id: o.to } }),
      }
      said.set(m.id, m)
      push('MESSAGE_CREATE', m)
      return m.id
    },
    press(post: DiscordPost, label: string, user = 'ME') {
      const b = post.body.components.flatMap((x: any) => x.components).find((x: any) => x.label === label)
      if (!b) throw new Error(`no button ${label} on ${JSON.stringify(post.body)}`)
      push('INTERACTION_CREATE', {
        id: id(),
        type: 3,
        token: 'tap',
        channel_id: post.channel,
        user: { id: user },
        message: { id: post.id },
        data: { custom_id: b.custom_id },
      })
    },
    cut: () => ws?.terminate(),
    posted: (f: (p: DiscordPost) => boolean) => until(() => posts.find(f), 10_000, 'a message in Discord'),
    stop() {
      Object.assign(discord, was)
      void srv.stop(true)
    },
  }
}

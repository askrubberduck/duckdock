// Slack as a bot meets it: the Web API and one socket, in this process. It delivers again what got no receipt.
import { slack } from '../../messengers/slack.ts'
import { until } from '../hostd-harness.ts'

export type Posted = { ts: string; thread: string; text: string; blocks: any[]; edits: number }
export function fakeSlack() {
  const was = { ...slack },
    posts: Posted[] = [],
    sockets = new Set<Bun.ServerWebSocket<unknown>>(),
    owed = new Map<string, string>(), // envelopes without a receipt
    log: any[] = [] // what the human's channel holds, for a bot that was away
  let n = 0,
    refuse: { method: string; answer: () => Response }[] = []
  const ts = () => `${Math.floor(Date.now() / 1000)}.${String(++n).padStart(6, '0')}`
  const ok = (x: object = {}) => Response.json({ ok: true, ...x })
  const srv: Bun.Server<undefined> = Bun.serve({
    port: 0,
    async fetch(req, s): Promise<Response | undefined> {
      const method = new URL(req.url).pathname.slice(1)
      if (method === 'socket') return s.upgrade(req) ? undefined : new Response('no', { status: 400 })
      const p = Object.fromEntries(new URLSearchParams(await req.text())),
        token = req.headers.get('authorization')
      if (token !== (method === 'apps.connections.open' ? 'Bearer app' : 'Bearer bot'))
        return Response.json({ ok: false, error: 'invalid_auth' })
      const no = refuse.find((r) => r.method === method)
      if (no) {
        refuse = refuse.filter((r) => r !== no)
        return no.answer()
      }
      switch (method) {
        case 'auth.test':
          return ok({ user_id: 'UBOT', user: 'quack', team: 'Pond' })
        case 'apps.connections.open':
          return ok({ url: `ws://localhost:${srv.port}/socket` })
        case 'chat.postMessage': {
          const x = { ts: ts(), thread: p.thread_ts!, text: p.text!, blocks: JSON.parse(p.blocks!), edits: 0 }
          posts.push(x)
          return ok({ ts: x.ts })
        }
        case 'chat.update': {
          const x = posts.find((y) => y.ts === p.ts)!
          Object.assign(x, { text: p.text!, blocks: JSON.parse(p.blocks!), edits: x.edits + 1 })
          return ok({ ts: x.ts })
        }
        case 'conversations.history':
          return ok({ messages: log.filter((m) => !m.thread_ts && Number(m.ts) > Number(p.oldest)) })
        case 'conversations.replies':
          return ok({ messages: log.filter((m) => m.thread_ts === p.ts && Number(m.ts) > Number(p.oldest)) })
        default:
          return Response.json({ ok: false, error: 'unknown_method' })
      }
    },
    websocket: {
      open(ws) {
        sockets.add(ws)
        ws.send(JSON.stringify({ type: 'hello' }))
        for (const x of owed.values()) ws.send(x)
      },
      message: (_, x) => void owed.delete(JSON.parse(String(x)).envelope_id),
      close: (ws) => void sockets.delete(ws),
    },
  })
  slack.api = `http://localhost:${srv.port}`
  const push = (type: string, payload: object) => {
    const id = crypto.randomUUID(),
      line = JSON.stringify({ type, envelope_id: id, payload })
    owed.set(id, line)
    for (const ws of [...sockets].slice(-1)) ws.send(line)
    return line
  }
  return {
    posts,
    owed,
    sockets,
    // The next call of the method gets this in place of its answer.
    refuse: (method: string, answer: () => Response) => void refuse.push({ method, answer }),
    // dm: in the bot's own channel, else a mention in #dev. Its ts.
    say(text: string, o: { user?: string; thread?: string; dm?: boolean; at?: string } = {}) {
      const dm = o.dm ?? true,
        m = {
          type: dm ? 'message' : 'app_mention',
          user: o.user ?? 'UME',
          text: dm ? text : `<@UBOT> ${text}`,
          ts: o.at ?? ts(),
          channel: dm ? 'DME' : 'CDEV',
          ...(dm && { channel_type: 'im' }),
          ...(o.thread && { thread_ts: o.thread }),
        }
      if (dm) log.push(m)
      push('events_api', { event: m })
      return m.ts
    },
    press(post: Posted, label: string, user = 'UME') {
      const button = post.blocks.flatMap((b) => b.elements ?? []).find((b) => b.text?.text === label)
      if (!button) throw new Error(`no button ${label} on ${JSON.stringify(post.blocks)}`)
      push('interactive', {
        type: 'block_actions',
        user: { id: user },
        container: { channel_id: 'DME', message_ts: post.ts, thread_ts: post.thread },
        actions: [{ value: button.value, action_ts: ts() }],
      })
    },
    cut: () => sockets.forEach((ws) => ws.close()),
    posted: (f: (p: Posted) => boolean) => until(() => posts.find(f), 10_000, 'a message in Slack'),
    stop() {
      Object.assign(slack, was)
      void srv.stop(true)
    },
  }
}

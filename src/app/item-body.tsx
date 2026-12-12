/** @jsxImportSource react */
// One feed item as a row: its body by kind, its omitted-event lines, a board thread; and the rows only it shows.

import { type CSSProperties, type ReactNode, useContext, useState } from 'react'

import { artName } from '../client/artifacts.ts'
import { fromOf } from '../client/board.ts'
import { sentRefs } from '../client/complete.ts'
import { AGENT_NAME, ctxSize, FROM_LOOK, fmtTime, fullTime, msgHead, msgState, stepLook } from '../client/look.ts'
import { loopback } from '../client/loopback.ts'
import { agentWho, bgEnd, doneStep, doneTitle, quietOut, todoCount } from '../client/steps.ts'
import { isAgentTool, noticeLine, key, report, switchLine, sessionOf, summary, type Key } from '../client/store.ts'
import { planHead } from '../client/tools.ts'
import {
  type Item,
  type Ev,
  type Thread,
  lineAsk,
  verdictCall,
  planItem,
  omittedIn,
  openKey,
  ctxKey,
  ctxParts,
  refsKey,
  type OpenKey,
} from '../client/transcript.ts'
import { t, tn } from '../i18n/index.ts'
import { type SessionId } from '../protocol.ts'
import { type LoadFile, type LoadImage, MsgText, remember } from './attach.tsx'
import { AskCard, Verdict, HostDown } from './chat-cards.tsx'
import { type Approve, TodoList, Approval } from './chat-composer.tsx'
import { FactorySayRow, BoardSayRow } from './chat-rows-board.tsx'
import { ReviewCard } from './chat-rows-review.tsx'
import {
  CopyBtn,
  Deliver,
  ForkBtn,
  HandBtn,
  LineAskRow,
  LinkRow,
  Mark,
  Omitted,
  OpenEvent,
  Opens,
  PlanFrom,
  QuestionBlock,
  Row,
  ShellRow,
  STEP_ICON,
  SWITCH_ICON,
  ThinkRow,
  ToolRow,
  type Link,
} from './chat-rows.tsx'
import type { ForkAt } from './chat.tsx'
import { ActLink, Link as WebLink, LinkHost, links, Markdown, OpenFile, OriginalLink, TicketText } from './markdown.tsx'
import { lab, openLinks } from './models.tsx'
import { linkVia } from './open-ask.tsx'
import { copy, isRemote } from './tauri.ts'
import { Chev, Icon } from './ui/icons.tsx'
import { Fold } from './ui/ui.tsx'

// A message hostd sent the chat (fromOf). Asking for work: a strip in its source's colour, its head and its text folded;
// else one line, a tool row's. Either shows the text the agent got, frame and all, on a click.
// Its text's fold opens by its openKey, the text as the agent got it by its ctxKey (it shows no context card).
function From({ i, link }: { i: Extract<Item, { k: 'user' }>; link?: Link }) {
  const e = i.e,
    o = useContext(Opens),
    folded = !o.isOpen(openKey(i), false),
    raw = o.isOpen(ctxKey(i), false)
  const f = fromOf(e.origin!),
    go = f.chat && link?.(f.chat.id).open,
    tone = { '--c': `var(--${f.tone})` } as CSSProperties
  const glyph = <span className="g">{f.glyph}</span>,
    time = (
      <span
        className="t"
        title={fullTime(e.ts)}
      >
        {fmtTime(e.ts)}
      </span>
    ),
    framed = <pre className="log">{e.text}</pre>
  if (!f.strip)
    return (
      <Row
        at={openKey(i)}
        className="tool-step recv-line"
        style={tone}
        head={
          <>
            <span className="hstack mono">
              {glyph}
              <span className="flex-none">{f.label}</span>
              <b className="trunc">
                {f.what}: {f.text.split('\n', 1)[0]}
              </b>
            </span>
            <span className="meta">{time}</span>
          </>
        }
      >
        {framed}
      </Row>
    )
  return (
    <div
      className="recv"
      style={tone}
    >
      <div className="h">
        {glyph}
        <b>{f.label}</b>
        {!f.named && '·'}
        {f.chat
          && (go ? (
            <button
              className="link trunc"
              onClick={go}
            >
              {f.chat.title}
            </button>
          ) : (
            <span>{f.chat.title}</span>
          ))}
        {f.by && <span>{f.by}</span>}
        {f.named && f.what && '·'}
        {f.what && <span>{f.what}</span>}
        {f.ticket && <TicketText s={f.ticket} />}
        {time}
        <CopyBtn text={f.text} />
      </div>
      <div className="b">
        <Fold
          open={!folded}
          toggle={() => o.toggle(openKey(i), !folded)}
        >
          <Markdown text={f.text} />
        </Fold>
      </div>
      <button
        type="button"
        className="link more"
        aria-expanded={raw}
        onClick={() => o.toggle(ctxKey(i), raw)}
      >
        <Chev />
        {t('msg.asGot')}
      </button>
      {raw && framed}
    </div>
  )
}

// A message from another chat, held for the user: its text and Deliver / Discard; once resolved, one line. Sent from
// here: one line that follows its resolution.
function MsgRow({ i, link }: { i: Extract<Item, { k: 'msg' }>; link?: Link }) {
  const deliver = useContext(Deliver),
    off = useContext(HostDown),
    keys = deliver?.keyed === i.e.id
  // The call in flight: hostd answers once the agent took the message, which can take its start or its turn.
  const [busy, setBusy] = useState<'deliver' | 'edit' | 'discard' | null>(null)
  const act = (b: NonNullable<typeof busy>, f: () => Promise<unknown> | undefined) => {
    setBusy(b)
    void Promise.resolve(f()).finally(() => setBusy(null))
  }
  const e = i.e,
    { text: said, role } = msgState(i.end)
  if (e.type === 'message_sent') {
    const go = link?.(e.to).open,
      tone = role === 'muted' ? '' : ` ${role}`
    return (
      <div className="msg-out">
        <div className="msg-head">
          <Icon
            name="arrowUpRight"
            size={12}
          />
          <span>
            {t('msg.to')}{' '}
            {go ? (
              <button
                className="link"
                onClick={go}
              >
                {e.toTitle}
              </button>
            ) : (
              e.toTitle
            )}
          </span>
          <span className={`pill${tone}`}>{said}</span>
        </div>
        <div className="msg-body">
          <TicketText s={e.text} />
        </div>
      </div>
    )
  }
  const head = msgHead(e)
  if (i.end || e.auto)
    return (
      <LinkRow
        text={e.auto && !i.end ? head : `${head} · ${said}`}
        open={link?.(e.from).open}
      />
    )
  return (
    <div className="decision">
      <div className="decision-head">
        <b>{head}</b>
      </div>
      <div className="output">
        <pre>{e.text}</pre>
      </div>
      <div className="decision-actions">
        <button
          className="btn solid sm"
          disabled={off || !deliver || !!busy}
          onClick={() => act('deliver', () => deliver?.act(e.id, true))}
        >
          {busy === 'deliver' ? t('msg.delivering') : t('msg.deliver')}
          {keys && <kbd>y</kbd>}
        </button>
        {e.returned && (
          <button
            className="btn sm"
            disabled={off || !deliver?.edit || !!busy}
            onClick={() => act('edit', () => deliver?.edit?.(e.id, e.text))}
          >
            {t('msg.edit')}
          </button>
        )}
        <button
          className="btn sm"
          disabled={off || !deliver || !!busy}
          onClick={() => act('discard', () => deliver?.act(e.id, false))}
        >
          {t('msg.discard')}
          {keys && <kbd>n</kbd>}
        </button>
      </div>
    </div>
  )
}

// A document the agent published: its title, path and note; Open shows it in the main area. Its text is the agent's.
function ArtifactCard({ e }: { e: Ev<'artifact'> }) {
  const ctx = useContext(OpenFile)
  if (!lab('artifacts')) return null // the Labs' artifacts off: no card
  const open = e.doc ? undefined : ctx // a Claude Doc (artifacts.html 2b) has no file: its Original alone
  const said = t(e.doc ? 'chat.artifactDoc' : 'chat.artifact')
  return (
    <AskCard
      head={
        <>
          {said} <b>{artName(e)}</b>
        </>
      }
      label={said}
      aside={<span className="muted mono trunc">{e.doc ? 'claude.ai' : e.path}</span>}
      foot={
        (open || e.url) && (
          <>
            {open && (
              <button
                className="btn sm"
                onClick={() =>
                  open({ path: e.path, title: e.title, art: { note: e.note, url: e.url, session: e.session } })
                }
              >
                {t('chat.artifactOpen')}
              </button>
            )}
            {e.url && <OriginalLink url={e.url} />}
          </>
        )
      }
    >
      {e.note && <div className="art-note">{e.note}</div>}
    </AskCard>
  )
}

// A link the agent or its command asks the human to open (url.ask). It opens by the Links setting, as any link a chat
// gives, and only on the human's click; the hint says how. Muted: it never closes. A paired device cannot reach a
// host's own address (localhost): Copy alone.
function OpenAskCard({ e }: { e: Ev<'open_ask'> }) {
  const host = useContext(LinkHost)
  const via = linkVia(host),
    local = !!loopback(e.url),
    stuck = isRemote && local
  const mode = openLinks()
  const hint = stuck
    ? t('chat.openAskCopy', { host: host ?? '' })
    : mode === 'ask'
      ? t('chat.openAskAsk')
      : isRemote
        ? t('chat.openAskDevice')
        : mode === 'host' && via
          ? t('chat.openAskHost', { host: via })
          : via && local
            ? t('chat.openAskTunnel')
            : t('chat.openAskSystem')
  const said = t(e.by === 'cli' ? 'chat.openAskCli' : 'chat.openAsk')
  // Decline settles the card in this view only: hostd keeps no answer to a link
  const [declined, setDeclined] = useState(false)
  return (
    <div
      className={declined ? 'decision settled' : 'decision'}
      role="region"
      aria-label={said}
    >
      <div className="decision-head">
        <b>{said}</b>
        {host && <span className="meta">{host}</span>}
      </div>
      {stuck || declined ? (
        <span className="url mono xs">{e.url}</span>
      ) : (
        <WebLink
          href={e.url}
          kind="host"
          className="url mono xs"
        >
          {e.url}
        </WebLink>
      )}
      {e.note && <div className="art-note">{e.note}</div>}
      {declined ? (
        <span className="xs muted">{t('chat.openAskDeclined')}</span>
      ) : (
        <div className="decision-actions">
          <button
            className="btn accent sm"
            onClick={() => (stuck ? copy(e.url) : links.host(e.url, host))}
          >
            {t(stuck ? 'open.copy' : 'chat.openAskOpen')}
          </button>
          <button
            className="btn sm"
            onClick={() => setDeclined(true)}
          >
            {t('chat.openAskDecline')}
          </button>
          <span className="xs muted">{hint}</span>
        </div>
      )}
    </div>
  )
}

// The human's text: the tags hostd read (sentRefs) link, a chat by Link, a file by OpenFile (its main-area tab);
// a ticket key as TicketText.
function TagText({ s, session, link }: { s: string; session: SessionId; link?: Link }) {
  const openFile = useContext(OpenFile)
  const out: ReactNode[] = []
  let at = 0
  for (const r of sentRefs(s, session)) {
    const open = r.kind === 'chat' ? link?.(r.ref).open : openFile && (() => openFile({ path: r.ref }))
    if (!open) continue
    out.push(
      <TicketText
        key={`t${at}`}
        s={s.slice(at, r.from)}
      />,
      <ActLink
        key={r.from}
        className="tk"
        act={open}
      >
        {s.slice(r.from, r.to)}
      </ActLink>,
    )
    at = r.to
  }
  return at ? (
    <>
      {out}
      <TicketText s={s.slice(at)} />
    </>
  ) : (
    <TicketText s={s} />
  )
}

// The context a fork's first message took to its agent (its user event's context): folded, the source chat named.
// refs: the snapshots of the message's tags (ctxParts), a card of their own.
function CtxCard({
  at,
  text,
  ctx,
  link,
  refs,
}: {
  at: OpenKey
  text: string
  ctx?: { from?: string; title?: string; turns: number }
  link?: Link
  refs?: boolean
}) {
  const title = !refs && (ctx?.title || (ctx?.from && link?.(ctx.from).title))
  return (
    <Row
      at={at}
      className="card tight ctx-card"
      line=""
      head={
        <>
          <Chev />
          <span className="ctx-title">
            {title ? t('handoff.ctxFrom', { title }) : refs ? t('mention.ctx') : t('handoff.ctx')}
          </span>
          <span className="muted">
            {[...(ctx?.turns && !refs ? [tn('handoff.ctxTurns', ctx.turns)] : []), ctxSize(text)].join(' · ')}
          </span>
          <CopyBtn text={text} />
        </>
      }
    >
      <pre>{text}</pre>
    </Row>
  )
}

// The mirror of a handed-off plan (a user event's planFrom): folded, its chat a link here; a copy's source on another
// host is named by the title it had then (i.plan.title), no link.
function PlanMirror({ i, from, link }: { i: Extract<Item, { k: 'user' }>; from: SessionId; link?: Link }) {
  const l = i.plan?.title ? undefined : link?.(from),
    title = `«${i.plan?.title || l?.title || from}»`,
    open = l?.open
  return (
    <PlanFrom
      at={openKey(i)}
      text={i.plan?.text ?? i.e.text}
      title={
        open ? (
          <button
            className="link"
            onClick={(ev) => (ev.preventDefault(), open())}
          >
            {title}
          </button>
        ) : (
          title
        )
      }
    />
  )
}

// An item, then a line for each of its events with a part not shown. pending, approve, link: a turn's own items only
// (a group's or an agent's steps are never asked about, nor a handoff).
export function ItemView(p: Parameters<typeof ItemBody>[0]) {
  const i = p.i,
    open = useContext(OpenEvent)
  const evs = omittedIn(i)
  return evs.length ? (
    <>
      <ItemBody {...p} />
      <Omitted
        evs={evs}
        open={open}
      />
    </>
  ) : (
    <ItemBody {...p} />
  )
}

function ItemBody({
  i,
  running,
  pending,
  strip,
  approve,
  link,
  k,
  image,
  file,
  fork,
  fresh,
}: {
  fork?: ForkAt // a plan's Fork, and its Hand off once decided
  i: Item
  running: boolean
  pending?: boolean
  strip?: string
  approve?: Approve
  link?: Link
  k?: Key
  image?: LoadImage
  file?: LoadFile
  fresh?: boolean
}) {
  switch (i.k) {
    case 'user': {
      if (i.e.origin && !i.e.planFrom)
        return (
          <From
            i={i}
            link={link}
          />
        )
      const mirror = i.e.planFrom && (
        <PlanMirror
          i={i}
          from={i.e.planFrom}
          link={link}
        />
      )
      // a mirror's own words: the human's after the plan (a copy's send), as a bubble below it
      const said = mirror ? (i.plan?.comment ?? '') : i.e.text
      const line = i.e.native && (
        <div className="trans-line">
          <span>{t('fork.native', { agent: AGENT_NAME[i.e.native] })}</span>
        </div>
      )
      const parts = i.e.context ? ctxParts(i.e.context) : undefined
      const card = (line || i.e.context || mirror) && (
        <>
          {line}
          {parts?.head && (
            <CtxCard
              at={ctxKey(i)}
              text={parts.head}
              ctx={i.ctx}
              link={link}
            />
          )}
          {parts?.refs && (
            <CtxCard
              at={refsKey(i)}
              text={parts.refs}
              refs
            />
          )}
          {mirror}
        </>
      )
      if (card && !said && !i.e.images?.length && !i.e.files?.length) return card
      const msg = (
        <div className={`user-wrap${fresh ? ' msg-in' : ''}`}>
          {k && image ? (
            <MsgText
              k={k}
              s={said}
              images={i.e.images}
              files={i.e.files}
              f={image}
              file={file}
              text={(x) => (
                <TagText
                  s={x}
                  session={i.e.session}
                  link={link}
                />
              )}
            />
          ) : (
            (said || (!i.e.images?.length && !i.e.files?.length)) && (
              <div className="user-msg">
                <TagText
                  s={said}
                  session={i.e.session}
                  link={link}
                />
              </div>
            )
          )}
          <div className="meta hstack reveal">
            <span title={fullTime(i.e.ts)}>{fmtTime(i.e.ts)}</span>
            <CopyBtn
              className=""
              text={said}
              {...(image && {
                also: () => remember({ s: said, images: i.e.images, files: i.e.files, f: image, file }),
              })}
            />
          </div>
        </div>
      )
      return card ? (
        <>
          {card}
          {msg}
        </>
      ) : (
        msg
      )
    }
    case 'text':
      return <Markdown text={i.e.text} />
    case 'think':
      return <ThinkRow e={i.e} />
    case 'usage_limit':
      return (
        <details className="usage-limit-history">
          <summary>
            <span aria-hidden="true">◷</span> {t('usageLimit.reached')}
          </summary>
          <pre>{i.e.message}</pre>
        </details>
      )
    case 'error':
      return (
        <div className="banner err">
          <pre>{i.e.message}</pre>
          <CopyBtn text={i.e.message} />
        </div>
      )
    case 'notice': {
      const l = noticeLine(i.e)
      return (
        <div className={`trans-line${i.e.kind === 'warning' ? ' warn' : ''}`}>
          <span className="mono">{l.glyph}</span>
          <span>{l.text}</span>
        </div>
      )
    }
    case 'handoff': {
      // A copy from another host: its source is a chat there, named by the title it had then; no link.
      const l = (i.e.type === 'forked' && i.e.fromHost
        ? undefined
        : link?.(i.e.type === 'forked' ? i.e.from : i.e.to)) ?? {
        title: '',
      }
      return (
        <LinkRow
          text={
            i.e.type === 'forked'
              ? i.e.fromHost
                ? t('fork.fromHost', { title: i.e.title ?? '', host: i.e.fromHost })
                : t('fork.from', { title: l.title })
              : t('handoff.to', { title: l.title, agent: AGENT_NAME[i.e.agent] })
          }
          open={l.open}
        />
      )
    }
    case 'switch':
      return (
        <div className="trans-line">
          <span className="hstack">
            <Icon name={SWITCH_ICON[i.e.type]} />
            {i.e.type === 'cleared'
              ? t('chat.cleared')
              : i.e.type === 'rewound'
                ? t('fork.line')
                : i.e.type === 'agent_stopped'
                  ? tn('stop.line', i.e.tasks, { why: t(`stop.${i.e.reason}`) })
                  : i.e.type === 'moved'
                    ? t('move.line', { host: i.e.fromHost })
                    : switchLine(i.e)}
          </span>
        </div>
      )
    case 'done': {
      const out = report(i.e.output).trim(),
        s = i.call && bgEnd(i.call) && doneStep(i.call, i.e)
      return (
        <Row
          at={openKey(i)}
          className="tool-step"
          tool={i.e.id}
          head={
            s ? (
              <>
                <span className="hstack mono">
                  <Mark l={stepLook(s, false, false)} />
                  <span className="flex-none">{s.title}</span>
                  <b className="trunc">{s.preview}</b>
                </span>
                {s.error && <span className="meta err trunc">{s.error}</span>}
              </>
            ) : (
              <>
                <span className="hstack">
                  <Mark
                    l={stepLook(
                      { kind: isAgentTool(i.call?.name ?? '') ? 'agent' : 'shell', isError: i.e.isError, done: true },
                      false,
                      false,
                    )}
                  />
                  <b className="flex-none">{doneTitle(i.call?.name ?? '')}</b>
                  {i.call && (
                    <span className="mono trunc">
                      {agentWho(i.call.input) && `${agentWho(i.call.input)} · `}
                      {`"${summary(i.call.input)}"`}
                    </span>
                  )}
                </span>
                <span className={`meta trunc${quietOut(i.e) ? ' out' : ' err'}`}>{out.split('\n')[0]}</span>
              </>
            )
          }
        >
          <div className="group-body">{i.e.isError ? <pre className="log">{out}</pre> : <Markdown text={out} />}</div>
        </Row>
      )
    }
    case 'artifact':
      return <ArtifactCard e={i.e} />
    case 'open':
      return <OpenAskCard e={i.e} />
    case 'review':
      return (
        <ReviewCard
          v={i.e.review}
          link={link}
        />
      )
    case 'shell':
      return <ShellRow i={i} />
    case 'msg':
      return (
        <MsgRow
          i={i}
          link={link}
        />
      )
    case 'q': // pending: QuestionCard answers it
      return (
        <QuestionBlock
          e={i.e}
          end={i.end}
        />
      )
    case 'todos':
      return i.fold ? (
        <div className="tool-line">
          <span className="hstack mono">
            <Icon name={STEP_ICON.todo} />
            {t('todos.updated')}
          </span>
          <span className="meta">{`${todoCount(i.e.items).done}/${i.e.items.length}`}</span>
        </div>
      ) : (
        <TodoList items={i.e.items} />
      )
    case 'tool': {
      const q = lineAsk(i)
      if (q)
        return (
          <LineAskRow
            x={i}
            q={q}
          />
        )
      const asking = !!i.ask && !i.decision // a call awaiting its approval shows as one
      const v = asking ? undefined : verdictCall(i)
      if (v)
        return (
          <Verdict
            criteria={v.criteria}
            notes={v.notes}
            open
          />
        )
      if (i.told && i.call && !asking && !i.result?.isError)
        return (
          <FactorySayRow
            p={i.told}
            ts={i.call.ts}
            at={openKey(i)}
          />
        )
      if (i.said && i.call && !asking && !i.result?.isError)
        return (
          <BoardSayRow
            p={i.said}
            ts={i.call.ts}
            link={link}
          />
        )
      const plan = planItem(i)
      if (plan) {
        const to = i.ans?.to,
          far = i.ans?.host, // a copy on that host: its row there, no link
          there = far && to ? sessionOf(key(far, to)) : undefined,
          l: ReturnType<Link> | undefined | '' =
            to && (far ? { title: `${there ? there.title : to} · ${far}`, status: there?.status } : link?.(to))
        return (
          <div className={`decision ${!i.decision ? 'plan' : i.decision === 'deny' && !to ? 'denied' : 'settled'}`}>
            <Row
              at={openKey(i)}
              dflt={!i.decision}
              line=""
              head={
                <>
                  <Chev />
                  {planHead(plan, i.ans)}
                </>
              }
            >
              {/* planHead is its heading: the plan's own first heading would be a second one */}
              <Markdown text={plan.replace(/^\s*#{1,6}\s.*\n?/, '')} />
              <div className="icon-row reveal">
                <CopyBtn
                  className=""
                  text={plan}
                />
                {fork && i.call && (
                  <ForkBtn
                    seq={i.call.seq}
                    fork={fork}
                  />
                )}
                {fork && i.decision && (
                  <HandBtn
                    go={(at) => fork.planTo(plan, at)}
                    hosts={fork.hosts}
                  />
                )}
              </div>
            </Row>
            {to && (
              <div className="plan-note">
                {`${t('ap.planRunBy')} `}
                {l && l.open ? (
                  <button
                    className="link"
                    onClick={l.open}
                  >
                    {l.title}
                  </button>
                ) : (
                  (l && l.title) || to
                )}
                {l && l.status && <span className="muted">{` · ${t(`status.${l.status}`)}`}</span>}
              </div>
            )}
            {i.ans?.message && <div className="plan-note">{`«${i.ans.message}»`}</div>}
          </div>
        )
      }
      return pending && approve && i.ask && !i.decision && i.ask.id !== strip ? (
        <Approval
          x={i}
          approve={approve}
        />
      ) : (
        <ToolRow
          x={i}
          running={running}
        />
      )
    }
  }
}

// A run of board posts with one chat (DD-178): one line, the chat a link, the post count, the newest post's start and
// the time span; open, the posts and wakes as they show alone.
export function ThreadRow({
  x,
  open,
  toggle,
  running,
  link,
}: {
  x: Thread
  open: boolean
  toggle: () => void
  running: boolean
  link?: Link
}) {
  const r = x.run,
    go = link?.(r.chat.id).open
  return (
    <div
      className="chat-thread"
      style={{ '--c': `var(--${FROM_LOOK.board.tone})` } as CSSProperties}
    >
      <div className="hrow xs">
        <button
          className="fold-row flex-none"
          aria-expanded={open}
          onClick={toggle}
        >
          <Chev />
          <span className="g">{FROM_LOOK.board.glyph}</span>
          <b>{t('say.thread')}</b>
        </button>
        {go ? (
          <button
            className="link trunc"
            onClick={go}
          >
            {r.chat.title}
          </button>
        ) : (
          <span className="link trunc">{r.chat.title}</span>
        )}
        <span
          className="muted trunc"
          title={r.last}
        >
          · {tn('say.threadOf', r.seqs.length, { text: r.last })}
        </span>
        <span
          className="meta ml-auto flex-none"
          title={`${fullTime(r.from)} – ${fullTime(r.to)}`}
        >
          {fmtTime(r.from)}–{fmtTime(r.to)}
        </span>
      </div>
      {open && (
        <div className="group-body">
          {x.items.map((i) => (
            <ItemView
              key={i.seq}
              i={i}
              running={running}
              link={link}
            />
          ))}
        </div>
      )}
    </div>
  )
}

/** @jsxImportSource react */
// One feed item as a row: its body by kind, its omitted-event lines, a board thread; and the rows only it shows. A tool
// call is here too: an agent's call holds its steps, items again.

import { type CSSProperties, type ReactNode, createContext, useContext, useState, useMemo } from 'react'

import { artName } from '../../client/artifacts.ts'
import { sentRefs } from '../../client/chat/complete.ts'
import { type ContextLine, contextLine, forkLine } from '../../client/chat/context.ts'
import { factoryNote, heldNote, noteOfUser, postNote, sentNote } from '../../client/chat/note.ts'
import {
  agentWho,
  doneStep,
  doneTitle,
  quietOut,
  todoCount,
  agentNow,
  callRuns,
  agentUses,
  saidBySub,
  denied,
  deniedBy,
  exitCode,
  failReason,
  isShell,
  readNote,
  stepOf,
} from '../../client/chat/steps.ts'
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
  type OpenKey,
  type Tool,
  callOf,
} from '../../client/chat/transcript.ts'
import { summary } from '../../client/format.ts'
import { isOutdated, useOutdated } from '../../client/installs/outdated.ts'
import { FROM_LOOK, msgHead, msgState, stepLook, agentName } from '../../client/look.ts'
import { loopback } from '../../client/ports/loopback.ts'
import { answeredBy } from '../../client/settings/rules-edit.ts'
import { isAgentTool, noticeLine, key, report, switchLine, sessionOf, type Key, taskRuns } from '../../client/store.ts'
import { fmtTime, timer, fullTime } from '../../client/time.ts'
import { t, tn, locale } from '../../i18n/index.ts'
import { lastStates } from '../../lib/redraw.ts'
import type { FactoryItem, SessionId } from '../../protocol.ts'
import { BotAnswer, Talk, TaskRow } from '../bots/talk.tsx'
import { ShutSites } from '../box-net.tsx'
import { linkVia } from '../dialogs/open-ask.tsx'
import { FilePreview, rendered } from '../files/viewer.tsx'
import { lab, openLinks } from '../shared-prefs.ts'
import { copy, isRemote } from '../tauri.ts'
import { Elapsed } from '../ui/elapsed.tsx'
import { Chev, Icon } from '../ui/icons.tsx'
import { Stat } from '../ui/ui.tsx'
import { type LoadFile, type LoadImage, MsgText, remember } from './attach.tsx'
import { AskCard, Verdict, HostDown, FileDiffs } from './cards.tsx'
import { TodoList, str } from './chat-composer.tsx'
import type { ForkAt } from './chat.tsx'
import { ActLink, Link as WebLink, LinkHost, links, Markdown, OpenFile, OriginalLink, TicketText } from './markdown.tsx'
import { NoteBlock } from './note.tsx'
import { ReviewCard } from './rows-review.tsx'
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
  PlanBlock,
  QuestionBlock,
  Row,
  ShellRow,
  STEP_ICON,
  SWITCH_ICON,
  ThinkRow,
  type Link,
  ChatFiles,
  ChatKey,
  headOf,
  LiveRows,
  liveOf,
  RunEnd,
  since,
} from './rows.tsx'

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
  const e = i.e
  if (e.type === 'message_sent')
    return (
      <NoteBlock
        n={sentNote(e, i.end)}
        ts={e.ts}
        at={openKey(i)}
        link={link}
      />
    )
  const head = msgHead(e)
  if (i.end || e.auto)
    return (
      <LinkRow
        text={e.auto && !i.end ? head : `${head} · ${msgState(i.end).text}`}
        open={link?.(e.from).open}
      />
    )
  return (
    <NoteBlock
      n={heldNote(e)}
      ts={e.ts}
      at={openKey(i)}
      link={link}
      foot={
        <>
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
        </>
      }
    />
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
    <AskCard
      className="url-ask"
      head={<b>{said}</b>}
      label={said}
      aside={host && <span className="meta">{host}</span>}
      done={declined}
      foot={
        !declined && (
          <>
            <button
              className="btn sm"
              onClick={() => setDeclined(true)}
            >
              {t('chat.openAskDecline')}
            </button>
            <button
              className="btn accent sm"
              onClick={() => (stuck ? copy(e.url) : links.host(e.url, host))}
            >
              {t(stuck ? 'open.copy' : 'chat.openAskOpen')}
              {!stuck && mode === 'ask' && '…'}
            </button>
            <span className="xs muted hint">{hint}</span>
          </>
        )
      }
    >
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
      {declined && <span className="xs muted">{t('chat.openAskDeclined')}</span>}
    </AskCard>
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

// Where a chat or a message came from (client/chat/context.ts): one line, its text on a click. No text: the line alone.
function CtxRow({ at, c, link }: { at: OpenKey; c: ContextLine; link?: Link }) {
  const open = c.chat?.id && link?.(c.chat.id).open
  const head = (
    <>
      {c.parts.length > 0 && <Chev />}
      <span>⑂ {c.label}</span>
      {c.chat && (
        <ChatName
          className="name trunc"
          title={c.chat.title}
          open={open}
        />
      )}
      {c.facts.length > 0 && <span className="facts trunc">· {c.facts.join(' · ')}</span>}
    </>
  )
  return c.parts.length ? (
    <Row
      at={at}
      line="fold-line"
      head={head}
    >
      <div className="group-body">
        {c.parts.map((p) => (
          <div key={p.label}>
            <div className="hstack">
              <b>{p.label}</b>
              <CopyBtn text={p.text} />
            </div>
            <pre className="log">{p.text}</pre>
          </div>
        ))}
      </div>
    </Row>
  ) : (
    <div className="fold-line">{head}</div>
  )
}

// A chat named inside a folded row's head: a link when it opens (the click does not fold the row).
const ChatName = ({ title, open, className = '' }: { title: string; open?: () => void; className?: string }) =>
  open ? (
    <button
      className={`link ${className}`}
      onClick={(ev) => (ev.preventDefault(), open())}
    >
      {title}
    </button>
  ) : (
    <span className={className}>{title}</span>
  )

// The mirror of a handed-off plan (a user event's planFrom): folded, its chat a link here; a copy's source on another
// host is named by the title it had then (i.plan.title), no link.
function PlanMirror({ i, from, link }: { i: Extract<Item, { k: 'user' }>; from: SessionId; link?: Link }) {
  const l = i.plan?.title ? undefined : link?.(from),
    title = i.plan?.title || l?.title || from
  return (
    <PlanBlock
      at={openKey(i)}
      plan={i.plan?.text ?? i.e.text}
      from={
        <>
          {`${t('msg.fromChat')} `}
          <ChatName
            title={title}
            open={l?.open}
          />
        </>
      }
    />
  )
}

// The open chat's factory item (its lane's): where a dispute stands.
export const LineItem = createContext<Pick<FactoryItem, 'waits'> | undefined>(undefined)

// An item, then a line for each of its events with a part not shown. pending, approve: a turn's own items only (a
// group's or an agent's steps are never asked about). link: these and a group's (a handoff among its service lines).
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

function Outdated({ host, e }: { host: string; e: Parameters<typeof useOutdated>[1] }) {
  const { text, note, act } = useOutdated(host, e),
    off = useContext(HostDown)
  return (
    <div className="banner err">
      <div className="grow">
        {text}
        {note && <div role="status">{note}</div>}
        <details className="usage-limit-history">
          <summary>{t('usageLimit.details')}</summary>
          <pre>{e.message}</pre>
        </details>
      </div>
      {act && (
        <button
          className="btn sm"
          disabled={off}
          title={act.tip}
          onClick={act.run}
        >
          {act.label}
        </button>
      )}
      <CopyBtn text={e.message} />
    </div>
  )
}

function ItemBody({
  i,
  running,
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
  link?: Link
  k?: Key
  image?: LoadImage
  file?: LoadFile
  fresh?: boolean
}) {
  const line = useContext(LineItem),
    talk = useContext(Talk),
    host = useContext(LinkHost)
  switch (i.k) {
    case 'user': {
      const note = i.e.planFrom ? undefined : noteOfUser(i.e)
      if (note)
        return (
          <NoteBlock
            n={note}
            ts={i.e.ts}
            at={openKey(i)}
            link={link}
            raw={i.e.origin && { at: ctxKey(i), text: i.e.text }}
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
      const ctx = contextLine(i, (id) => link?.(id).title)
      const card = (ctx || mirror) && (
        <>
          {ctx && (
            <CtxRow
              at={ctxKey(i)}
              c={ctx}
              link={link}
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
      if (isOutdated(i.e) && host)
        return (
          <Outdated
            host={host}
            e={i.e}
          />
        )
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
      if (i.e.type === 'forked')
        return (
          <CtxRow
            at={openKey(i)}
            c={forkLine(i.e, (id) => link?.(id).title)}
            link={link}
          />
        )
      const l = link?.(i.e.to)
      return (
        <LinkRow
          text={t('handoff.to', { title: l?.title ?? '', agent: agentName(i.e.agent) })}
          open={l?.open}
        />
      )
    }
    case 'switch':
      return (
        <div className="trans-line">
          <span className="hstack">
            <Icon name={SWITCH_ICON[i.e.type]} />
            {switchLine(i.e)}
          </span>
        </div>
      )
    case 'done': {
      const s = i.call && !isAgentTool(i.call.name) && doneStep(i.call, i.e),
        text = report(i.e.output),
        out = (i.call && isShell(i.call) ? lastStates(text) : text).trim()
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
    case 'bot':
      return <BotAnswer i={i} />
    case 'msg':
      if (talk && i.e.type === 'message_sent') return <TaskRow e={i.e} />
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
      const say =
        asking || i.result?.isError
          ? undefined
          : (i.told && factoryNote(i.told, line)) || (i.said && postNote(i.said, (id) => link?.(id).title))
      if (say && i.call)
        return (
          <NoteBlock
            n={say}
            ts={i.call.ts}
            at={openKey(i)}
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
          <PlanBlock
            at={openKey(i)}
            denied={i.decision === 'deny' && !to}
            dflt={!i.decision}
            plan={plan}
            ans={i.ans}
            run={
              to && (
                <>
                  <span>
                    {`${t('ap.planRunBy')} `}
                    <ChatName
                      title={(l && l.title) || to}
                      open={l ? l.open : undefined}
                    />
                  </span>
                  {l && l.status && <span>{t(`status.${l.status}`)}</span>}
                </>
              )
            }
            say={i.ans?.message}
            tools={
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
            }
          />
        )
      }
      return (
        <ToolRow
          x={i}
          running={running}
        />
      )
    }
  }
}

// An Agent call: one line with its step count and state; open, its steps and the report (hand-back frame dropped).
// compact, running (a closed group's row): who and what, its step now and its age.
function AgentRow({ x, running, compact }: { x: Tool; running: boolean; compact: boolean }) {
  const k = useContext(ChatKey)
  const r = x.result,
    sub = x.sub ?? [],
    last = sub.findLast((i): i is Tool => i.k === 'tool' && !!i.call)?.call
  const now = agentNow(x.step, last),
    uses = agentUses(sub.filter((i) => i.k === 'tool').length, x.step)
  const out = r ? report(r.output).trim() : '',
    dup = !r?.isError && saidBySub(sub.findLast((i) => i.k === 'text')?.e.text, out) // an error shows always
  const runs = callRuns(r, running, { bg: !!k && taskRuns(k, x.id) }),
    l = stepLook({ kind: 'agent', isError: !!r?.isError, done: !!r }, runs, false),
    no = deniedBy(r), // duckdock's check denied its start
    who = agentWho(x.call?.input),
    brief = compact && runs
  const head = (
    <>
      <span className="hstack">
        <Mark l={l} />
        <b className="flex-none">{(brief && who) || t('step.agent')}</b>
        <span className="mono trunc">
          {!brief && who && `${who} · `}
          <TicketText s={summary(x.call?.input)} />
        </span>
      </span>
      {no ? (
        <span className="meta err trunc">{t('sub.denied')}</span>
      ) : brief ? (
        <>
          <span className="meta trunc">{now}</span>
          {x.call && (
            <span className="meta">
              <Elapsed
                from={since(x.call.ts)}
                whole
              />
            </span>
          )}
        </>
      ) : (
        <span className="meta trunc">
          {tn('count.toolUses', uses)}
          {(l.state === 'run' || l.state === 'cut') && ` · ${t(l.state === 'run' ? 'ev.running' : 'chat.interrupted')}`}
          {runs && now && ` · ${now}`}
          {!compact && out && (
            <span className={quietOut(r) ? 'out' : 'err'}>{` · ${out.split('\n')[0]!.replace(/^#+\s*/, '')}`}</span>
          )}
        </span>
      )}
    </>
  )
  if (no)
    return (
      <div
        className="vstack gap-1"
        data-tool={x.id}
      >
        <div className="tool-line">{head}</div>
        <div className="err deny-why">{no}</div>
      </div>
    )
  return (
    <Row
      at={openKey(x)}
      className="tool-step"
      tool={x.id}
      head={head}
    >
      <div className="group-body">
        {sub.map((i) => (
          <ItemView
            key={i.seq}
            i={i}
            running={running}
          />
        ))}
        {runs && k && x.call && (
          <LiveRows
            k={k}
            parent={x.call.id}
          />
        )}
        {out && !dup && (r!.isError ? <pre className="log">{out}</pre> : <Markdown text={out} />)}
      </div>
    </Row>
  )
}

// One step, one line: [kind icon or state] title preview … hint, and a file edit's +/- at the right. Open: its input
// in full, then its diff or output; while it runs, its output's last lines: a closed row keeps its height. Its step (an
// edit's diff) worked out once per event, the body only while open: a hundred closed edits would otherwise hold tens of
// thousands of diff lines in the page.
export function ToolRow({ x, running, compact = false }: { x: Tool; running: boolean; compact?: boolean }) {
  const open = useContext(Opens).isOpen(openKey(x), false)
  const k = useContext(ChatKey)
  const at = useContext(ChatFiles)
  const input = x.call?.input ?? x.ask?.input
  const asking = !x.call && !!x.ask && !x.decision
  const spin = callRuns(x.result, running, { asking, bg: !!k && taskRuns(k, x.id) })
  const s = useMemo(
    () => stepOf(callOf(x), x.result, x.call?.ts, compact ? undefined : spin),
    [x.call, x.ask, x.result, compact, spin],
  )
  const bad = s.isError || denied(x.decision)
  // the output as it shows, and what the closed line says of it, read once for each result (locale: read is text)
  const { out, first, more, read, code } = useMemo(() => {
    const raw = x.result?.output ?? '',
      out = s.kind === 'shell' ? lastStates(raw) : raw
    return { out, ...headOf(out), read: x.result ? readNote(s, raw, bad) : '', code: exitCode(raw) }
  }, [s, x.result, bad, locale()])
  if (x.sub || isAgentTool(x.call?.name ?? ''))
    return (
      <AgentRow
        x={x}
        running={running}
        compact={compact}
      />
    )
  const ch = s.change
  const cmd = str((input as { command?: unknown } | null)?.command)
  const shell = s.kind === 'shell',
    live = liveOf(k, x.id, x.call?.ts, spin)
  const why = failReason(s.error, shell && x.result && s.ms !== undefined ? code : undefined)
  const decision = x.decision && ((x.ans && answeredBy(x.ans)) ?? t(`decision.${x.decision}`))
  const l = stepLook(s, spin, asking, bad)
  // a read of one file with a rendered view (an image, a pdf, html, md): open, it shows as its tab does
  const shown = s.kind === 'read' && s.done && !bad && s.files?.length === 1 && rendered(s.files[0]!) && s.files[0]
  const head = (
    <>
      <span className="hstack mono">
        <Mark l={l} />
        {/* a shell step's description is its title and has no preview: it is the part that gives way */}
        <span className={s.preview ? 'trunc step-name' : 'trunc'}>{s.title}</span>
        <b className="trunc">
          <TicketText s={s.preview} />
        </b>
        {denied(x.decision) && <span className="err flex-none">{decision}</span>}
        {!compact && x.ans?.by && x.ans.message && <span className="muted trunc">· {x.ans.message}</span>}
      </span>
      {live.age
        ?? (l.state === 'cut' ? (
          <span className="meta trunc">{t('chat.interrupted')}</span>
        ) : (
          !compact
          && !ch
          && !(s.act && !s.error)
          && !(s.error && !why)
          && (why || read || out) && (
            <span className={`meta trunc${why || read ? '' : ' out'}`}>
              {why ? (
                <>
                  <span className="err">{why}</span>
                  {shell && x.result && ' ·'}
                </>
              ) : read ? (
                read
              ) : (
                <>
                  {first}
                  {more ? ` ${tn('count.lines', more)}` : ''}
                </>
              )}
            </span>
          )
        ))}
      {shell && x.result && (
        <RunEnd
          ms={s.ms}
          ok={!s.isError}
          code={code}
        />
      )}
      {s.on && <span className="meta trunc">{`· ${s.on}`}</span>}
      {ch && (
        <Stat
          className="meta flex-none"
          title={ch.path}
          add={ch.add}
          del={ch.del}
        />
      )}
    </>
  )
  return (
    <>
      <Row
        at={openKey(x)}
        className="tool-step"
        title={
          [!denied(x.decision) && decision, s.ms !== undefined && timer(s.ms)].filter(Boolean).join(' · ') || undefined
        }
        head={head}
      >
        {open && decision && !denied(x.decision) && <div className="decided">{decision}</div>}
        {/* a read shown as its view: the head names the file, its input says no more */}
        {open && !ch && !(at && shown) && input !== undefined && (
          <pre className="log args">{cmd ?? (typeof input === 'string' ? input : JSON.stringify(input, null, 2))}</pre>
        )}
        {open
          && (ch ? (
            <FileDiffs ch={ch} />
          ) : at && shown ? (
            <FilePreview
              at={at}
              path={shown}
            />
          ) : (
            out && <pre className="log">{out}</pre>
          ))}
        {open && at && s.shut && (
          <ShutSites
            at={at}
            sites={s.shut}
          />
        )}
      </Row>
      {open && live.lines}
    </>
  )
}

// A run of board posts with one chat (DD-178): one line, the chat a link, the post count, the newest post's start and
// the time span; open, the posts and wakes as they show alone.
export function ThreadRow({ x, running, link }: { x: Thread; running: boolean; link?: Link }) {
  const o = useContext(Opens),
    open = o.isOpen(openKey(x), false),
    r = x.run,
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
          onClick={() => o.toggle(openKey(x), open)}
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

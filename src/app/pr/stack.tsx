/** @jsxImportSource react */
// A PR's stack in the app: its place as a chip ("2/3") beside the PR's number, in the panel's head (panel/pr.tsx) and the
// PR's tab (full.tsx). The chip opens the layers in a popover. A rebase that stopped has a banner of its own under
// both heads, so that it shows while the popover is closed.
import { useState } from 'react'
import { createPortal } from 'react-dom'

import { PR_STATUS_ROLE, prRole, prStatus, prWords, type GhRole } from '../../client/look.ts'
import {
  forgeName,
  holderOf,
  holdWords,
  layerLook,
  layerRebase,
  stackBase,
  stackDone,
  stackGate,
  stackPlace,
  stackRows,
  stackTitle,
  type StackHold,
} from '../../client/prs/prs.ts'
import { stopSync, syncDue, syncKey, syncPlace, useStackSync } from '../../client/prs/stack-sync.ts'
import { useGitBusy } from '../../client/scope.ts'
import { wsLabel } from '../../client/store.ts'
import { t, tn } from '../../i18n/index.ts'
import { forgeCan, type PullRequest, type Workspace, type WorkspaceStatus } from '../../protocol.ts'
import { links } from '../chat/markdown.tsx'
import { stackRowItems } from '../items/pr.ts'
import { Chev, Icon } from '../ui/icons.tsx'
import { MenuButton, Popover } from '../ui/menu.tsx'
import { prMain, STATUS_ICON, StatusIcon, type PrActs } from './parts.tsx'

// own: pr is this workspace's, so its layer may be rebased here. st: the workspace's status (a git operation under way).
type StackProps = {
  host: string
  ws: Workspace
  pr: PullRequest
  stack: PullRequest[]
  others: Workspace[]
  acts: PrActs
  own: boolean
  st?: WorkspaceStatus | null
}

// The colour of what holds a stack merge: the PR's head and the popover's.
export const holdRole = (h: StackHold): GhRole => (h.why === 'behind' ? 'gh-attention' : prRole(h.pr))

export function StackChip(o: StackProps) {
  const { pr, stack } = o
  const [at, setAt] = useState<DOMRect | null>(null)
  const sync = useStackSync(syncKey(o.host, stack)),
    { i, n } = stackPlace(stack, pr),
    title = sync ? `${stackTitle(stack, pr)} · ${syncPlace(sync)}` : stackTitle(stack, pr)
  return (
    <>
      <button
        type="button"
        className={`btn sm stack-chip${at ? ' on' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={!!at}
        aria-label={title}
        title={title}
        onClick={(e) => setAt(at ? null : e.currentTarget.getBoundingClientRect())}
      >
        <StatusIcon
          name={sync ? 'spin' : 'layers'}
          size={12}
        />
        {i}/{n}
      </button>
      {at
        ? createPortal(
            <Popover
              anchor={at}
              close={() => setAt(null)}
              className="menu stack-pop"
              role="dialog"
              aria-label={stackTitle(stack, pr)}
            >
              <StackLayers
                {...o}
                close={() => setAt(null)}
              />
            </Popover>,
            document.body,
          )
        : null}
    </>
  )
}

// The popover's head in words: a stack merged whole, what holds the merge up to pr, else pr's own status.
function headWords(stack: PullRequest[], pr: PullRequest): [GhRole, string] {
  if (stackDone(stack)) return ['gh-done', stackTitle(stack, pr)]
  const gate = stackGate(stack, pr)
  if (gate?.hold) return [holdRole(gate.hold), holdWords(gate.hold, gate.hold.why !== 'behind')]
  const s = prStatus(pr)
  return [PR_STATUS_ROLE[s], gate && s === 'ready' ? t('pr.stackReady', { n: pr.number }) : prWords(pr)]
}

// The popover's content: the verdict with the one act that moves the stack on (Stop of a sync, Rebase of this
// workspace's layer, else the whole stack's sync), then the layers, top first and the trunk last (stackRows).
export function StackLayers(o: StackProps & { close: () => void }) {
  const { host, pr, stack, others, acts, own, st, close } = o
  const [shown, setShown] = useState<number[]>([]) // the open rows of merged layers, by their top one
  const key = syncKey(host, stack),
    sync = useStackSync(key),
    lr = layerRebase(stack, pr),
    gitBusy = useGitBusy(host, o.ws.id),
    [role, words] = headWords(stack, pr)
  // closed first: a busy workspace asks in a dialog, and the popover would lie over it
  const rebase = () => (close(), void rebaseLayer(acts, stack, pr))
  const row = (p: PullRequest) => (
    <StackRow
      key={p.number}
      {...o}
      p={p}
    />
  )
  return (
    <>
      <div className="stack-head">
        <span
          className={`trunc ${sync ? 'muted' : role}`}
          title={words}
        >
          {sync ? syncPlace(sync) : words}
        </span>
        {sync ? (
          <button
            className="btn sm flex-none"
            disabled={sync.stop}
            onClick={() => stopSync(key)}
          >
            {t('pr.syncStop')}
          </button>
        ) : st?.op === 'rebase' ? null : own && lr.due ? (
          <button
            className="btn sm solid flex-none"
            disabled={!!st?.op || !!gitBusy}
            title={t('pr.stackRebaseHint', { onto: lr.onto })}
            onClick={rebase}
          >
            <Icon
              name="refresh"
              size={12}
            />
            {t('pr.stackRebaseBtn')}
          </button>
        ) : syncDue(stack) ? (
          <button
            className="btn sm flex-none"
            title={t('pr.sync')}
            onClick={() => (close(), acts.syncStack(stack, others))}
          >
            {t('pr.syncBtn')}
          </button>
        ) : null}
      </div>
      <div className="stack-list">
        {stackRows(stack, pr).map((r) => {
          if (!Array.isArray(r)) return row(r)
          const id = r[0]!.number,
            open = shown.includes(id)
          return [
            <button
              key={`m${id}`}
              className="row stack-row"
              aria-expanded={open}
              onClick={() => setShown(open ? shown.filter((n) => n !== id) : [...shown, id])}
            >
              <span className="stack-mark">
                <span className="lead">
                  <Chev />
                </span>
              </span>
              <span className="grow trunc muted">
                {tn('pr.stackMerged', r.length)}
                {open ? null : <span className="mono xs"> {r.map((p) => `#${p.number}`).join(' ')}</span>}
              </span>
            </button>,
            ...(open ? r.map(row) : []),
          ]
        })}
        <div className="stack-row trunk">
          <span className="stack-mark">
            <span className="lead">
              <Icon
                name="gitBranch"
                size={12}
              />
            </span>
          </span>
          <span className="mono xs muted trunc">{stackBase(stack, pr)}</span>
        </div>
      </div>
    </>
  )
}

// A layer: its status, its title, its number and branch, then what holds it and the other workspace that has it. A press
// opens its PR's tab. The ring at the end: filled, the layer this workspace is on; a press on another one brings the
// workspace there, or opens the workspace that has it (client/prs/prs.ts switchPr, which asks first). ⋯: stackRowItems.
function StackRow({ host, ws, pr, stack, others, acts, close, p }: StackProps & { close: () => void; p: PullRequest }) {
  const w = holderOf(p, ws.projectId, others, ws.id),
    here = w?.id === ws.id,
    other = here ? undefined : w,
    m = prMain(p, ws, stack),
    moving = useGitBusy(host, w?.id ?? ws.id) === 'stackRebase' && !!w,
    look = layerLook(p),
    words = moving ? t('pr.syncMoving') : look.words,
    s = prStatus(p),
    icon = moving ? 'spin' : s === 'ready' && p.behind ? 'refresh' : STATUS_ICON[s],
    merge = m.merges && !m.why && !m.hold && forgeCan(acts.forge, 'pr.mergeStack') ? m.merges : undefined,
    ring = here ? t('pr.layerHere') : other ? t('pr.toWs', { name: wsLabel(other) }) : t('pr.switchTo', { n: p.number })
  const open = () => (close(), acts.openPr(p.number))
  return (
    <div
      role="button"
      tabIndex={0}
      aria-current={p.number === pr.number || undefined}
      className={`row stack-row${p.number === pr.number ? ' on' : ''}`}
      title={p.title}
      onClick={open}
      onKeyDown={(e) =>
        e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open())
      }
    >
      <span
        className={`stack-mark ${look.role}`}
        role="img"
        aria-label={prWords(p)}
      >
        <span className="lead">
          <StatusIcon name={icon} />
        </span>
      </span>
      <span className="grow">
        <span className="stack-title trunc">{p.title}</span>
        <span className="stack-sub mono trunc">
          #{p.number} · {p.head}
        </span>
        {words ? (
          <span
            className={`stack-sub trunc ${look.role}`}
            title={p.behind ? t('pr.behindHint') : undefined}
          >
            {words}
          </span>
        ) : null}
        {other ? <span className="stack-sub trunc">{t('pr.layerIn', { name: wsLabel(other) })}</span> : null}
      </span>
      <span
        className="stack-acts"
        onClick={(e) => e.stopPropagation()}
      >
        <MenuButton
          className="icon-btn stack-more"
          label={t('menu.more')}
          first
          items={() =>
            stackRowItems(
              { n: p.number, merged: p.state === 'merged', held: !!w, forge: forgeName(p) },
              {
                openTab: open,
                newWs: () => (close(), acts.newWs(p)),
                switchTo: () => (close(), acts.switchTo(p)),
                openGh: () => links.git(p.url, host),
                ...(merge && { merge: () => (close(), acts.mergeStack(p, merge)) }),
              },
            )
          }
        >
          <Icon name="more" />
        </MenuButton>
        {w || p.state === 'open' ? (
          <button
            type="button"
            className="stack-ring"
            aria-pressed={here}
            aria-label={ring}
            title={ring}
            onClick={() => !here && (close(), acts.switchTo(p))}
          />
        ) : null}
      </span>
    </div>
  )
}

// This workspace's own layer pr moved where it belongs (layerRebase).
export function rebaseLayer(acts: PrActs, stack: PullRequest[], pr: PullRequest) {
  const { onto, from, retarget } = layerRebase(stack, pr)
  return acts.stackGit('stackRebase', { onto, ...(from && { from }), ...(retarget && { retarget: pr.number }) })
}

// Where pr's rebase goes, for its banner: its layer's place, else its base.
export const rebaseOnto = (stack: PullRequest[] | null, pr: PullRequest) =>
  stack ? layerRebase(stack, pr).onto : pr.base

// This workspace's rebase under way, its own layer's or another: its conflicts, Continue, to the chat, Abort.
export function RebaseBanner({ onto, st, acts }: { onto: string; st: WorkspaceStatus; acts: PrActs }) {
  const [busy, setBusy] = useState(false)
  const files = st.conflicts ?? []
  const git = (op: 'stackContinue' | 'abort') => (setBusy(true), acts.stackGit(op, {}).finally(() => setBusy(false)))
  return (
    <div className="banner warn vstack items-start stack-banner">
      <div>{t(files.length ? 'git.opConflicts' : 'git.op', { op: 'rebase', n: files.length })}</div>
      {files.map((f) => (
        <div
          key={f}
          className="mono xs"
        >
          {f}
        </div>
      ))}
      <div className="hrow gap-1">
        <button
          className="btn sm solid"
          disabled={busy}
          onClick={() => void git('stackContinue')}
        >
          {t('pr.stackContinue')}
        </button>
        {acts.fix && files.length ? (
          <button
            className="btn sm"
            onClick={() => void acts.fix?.(t('pr.stackFix', { onto, files: files.join(', ') }))}
          >
            {t('pr.toChat')}
          </button>
        ) : null}
        <button
          className="btn sm"
          disabled={busy}
          onClick={() => acts.confirm(t('git.abortAsk', { op: 'rebase' }), t('git.abort'), () => git('abort'))}
        >
          {t('git.abort')}
        </button>
      </div>
    </div>
  )
}

/** @jsxImportSource react */
// The app's dialogs (main.tsx's overlays) and what they share with it.
import { Fragment, useEffect, useRef, useState } from 'react'

import { LABS } from '../client/labs.ts'
import { prOf } from '../client/prs.ts'
import { cloneDir } from '../client/sidebar.ts'
import { aliasOf } from '../client/sshconfig.ts'
import { key, loadPrs, loadTickets, notify, rows, shownDir, state, wsLabel, msg, notifyError } from '../client/store.ts'
import type { createWsClient } from '../client/ws.ts'
import { t } from '../i18n/index.ts'
import {
  AGENTS,
  type AgentKind,
  type HostSettings,
  type PermissionMode,
  type Project,
  type Result,
  secretNames,
  type Session,
  type Workspace,
  type WorkspaceMode,
  type ProjectId,
  type PostId,
} from '../protocol.ts'
import { keyOf as ticketKey, slugOf, type Ticket } from '../tickets-shared.ts'
import type { Enqueue, FactoryView } from './factory.tsx'
import { checkState, CheckList, cmdOf, formErrors, formOf, HostForm, useCheck } from './hostform.tsx'
import { ALT, kbd, letter, MAC, MOD } from './keys.ts'
import { fastOf, hostBrowsing, setLinks, SLOT_KEY, type Slot, slotLabel } from './models.tsx'
import { notices } from './notices.ts'
import { prefs } from './prefs.ts'
import { useExpert } from './settings-host.tsx'
import { useLoad } from './settings-kit.tsx'
import type { SettingsTab } from './settings.tsx'
import { isRemote } from './tauri.ts'
import { Chev, Icon } from './ui/icons.tsx'
import { Chip, PickList, Seg } from './ui/menu.tsx'
import { Confirm, Dialog, Empty, IconButton, Switch } from './ui/ui.tsx'

export type Row = ReturnType<typeof rows>[number]
export type Client = ReturnType<typeof createWsClient>

export type Overlay =
  | { k: 'palette'; q: string }
  | { k: 'search'; q: string } // every message hit (palette.tsx AllMatches); esc goes back to the palette
  | { k: 'keys' }
  | { k: 'notices' } // recent notices, newest first
  | { k: 'confirm'; text: string; act: () => Promise<unknown>; label?: string; danger?: false }
  | { k: 'host' }
  | { k: 'project'; host: string; q: string }
  | { k: 'workspace'; host: string; project: Project; ticket?: Ticket } // ticket: Start work's, picked in the Ticket source
  | { k: 'work'; item?: string } // the Work board (work.tsx), or the item with that key
  | { k: 'factory'; pre?: Enqueue; fv?: FactoryView } // the Factory (factory.tsx) in its view (default floor); pre: its enqueue form filled in
  | { k: 'import' }
  | { k: 'labs' } // features in testing (prefs.ts LABS), reached only from the palette
  | { k: 'viewLog'; title: string; log: string } // a view's failed build: its log's tail
  | { k: 'usage' } // the chat's usage popover
  | { k: 'report' } // the usage report of every host (report.tsx)
  | { k: 'board'; host: string; project: ProjectId; at?: PostId } // a project's board (board.tsx); at: scrolled to
  | { k: 'handoff'; r: Row; slot: Slot } // continue the chat with another agent
  | { k: 'move'; host: string; ws: Workspace; to?: string }
  | { k: 'settings'; tab: SettingsTab; host?: string; project?: string; agent?: AgentKind; sec?: string }

// Esc in a dialog the Work board opened itself (its confirm): that dialog's to close, not the board.
export const boardDialogEsc = (ov: Overlay | null, t: Element) => ov?.k === 'work' && !!t.closest?.('.modal')

export const run = (p: Promise<unknown>) => p.catch((e) => notifyError(e))
// Home dir per host (from fs.list), to show paths as ~/…
export const homes = new Map<string, string>()
export const tilde = (host: string, p: string) => {
  const h = homes.get(host)
  return h && (p === h || p.startsWith(`${h}/`)) ? `~${p.slice(h.length)}` : p
}
export const parent = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/'

// Modal form; FormData values arrive trimmed. On success shows the overlay submit returns (or none);
// on failure toasts and stays open.
export function FormModal({
  title,
  label,
  submit,
  close,
  children,
}: {
  title: string
  label: string
  submit: (v: Record<string, string>) => Promise<Overlay | void>
  close: (next?: Overlay | null) => void
  children: React.ReactNode
}) {
  const [busy, setBusy] = useState(false)
  return (
    <Dialog
      className="form-modal"
      aria-busy={busy}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          setBusy(true)
          const v = Object.fromEntries([...new FormData(e.currentTarget)].map(([k, x]) => [k, String(x).trim()]))
          submit(v).then(
            (next) => close(next ?? null),
            (err) => (notifyError(err), setBusy(false)),
          )
        }}
      >
        <h3>{title}</h3>
        {children}
        <div className="actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => close()}
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="primary"
            disabled={busy}
          >
            {busy ? '…' : label}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

// The host's settings, fetched again when reload changes. null until they load.
export const useHostSettings = (call: Client['call'], host: string | undefined, reload: unknown): HostSettings | null =>
  useLoad(
    () => (host ? call(host, 'settings.get', {}).then((v) => v.host) : Promise.resolve(null)),
    [host, reload],
    [host],
  )[0]
// The permission a chat gets when session.create omits it: "ask" in an unsafe project, else the host's
// agent setting, else bypass. null until the host settings load.
export const defaultPerm = (hs: HostSettings | null, agent: AgentKind, unsafe: boolean): PermissionMode | null =>
  unsafe ? 'ask' : hs ? (hs.agents?.[agent]?.defaultPermission ?? 'bypass') : null
// "" = omit permission; the chip names what that resolves to without sending it.
// Bypass, picked or the default, shows in --warn and says on hover what it means.
export function PermChip({
  value,
  set,
  def,
  prefix,
}: {
  value: '' | PermissionMode
  set: (v: '' | PermissionMode) => void
  def: PermissionMode | null
  prefix?: string
}) {
  const bypass = (value || def) === 'bypass'
  return (
    <Chip
      prefix={prefix}
      value={value}
      onChange={set}
      warn={bypass}
      title={bypass ? t('chat.bypassTip') : undefined}
      options={[
        { value: '', label: def ? t('chat.permDefault', { mode: t(`perm.${def}`) }) : t('common.default') },
        { value: 'bypass', label: t('perm.bypass') },
        { value: 'ask', label: t('perm.ask') },
      ]}
    />
  )
}
// Whether a new chat of the project starts in plan mode: its effective plan setting. null until it loads.
export const usePlanDefault = (
  call: Client['call'],
  host: string | undefined,
  project: ProjectId | undefined,
  reload: unknown,
): boolean | null =>
  useLoad(
    () =>
      host && project
        ? call(host, 'settings.get', { project }).then((v) => v.effective.plan ?? true)
        : Promise.resolve(null),
    [host, project, reload],
    [host, project],
  )[0]
export type PlanPick = '' | 'on' | 'off'
// on, set and lock: a device turns plan mode on, never off (serve --remote refuses it)
export type PlanToggle = { on: boolean; set: (on: boolean) => void; lock?: boolean }
// Shown while plan mode is on (the + menu or ⇧Tab turns it on); a click turns it off, unless locked.
export const PlanBadge = ({ on, set, lock }: PlanToggle) =>
  !on ? null : lock ? (
    <span className="chip on">
      <Icon
        name="listChecks"
        size={12}
      />{' '}
      {t('chat.planMode')}
    </span>
  ) : (
    <button
      className="chip on"
      title={t('chat.planOff')}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => set(false)}
    >
      <Icon
        name="listChecks"
        size={12}
      />{' '}
      {t('chat.planMode')}{' '}
      <Icon
        name="x"
        size={10}
      />
    </button>
  )
export const planKey = (e: React.KeyboardEvent, flip: () => void) =>
  e.key === 'Tab' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && (e.preventDefault(), flip(), true)
const AGENT_CHOICES = AGENTS.map((a) => ({ value: a, label: a }))

// Continue a chat in a new one with another agent (session.handoff): an optional instruction, the permission.
export function HandoffModal({
  call,
  r,
  slot,
  def,
  close,
  done,
}: {
  call: Client['call']
  r: Row
  slot: Slot
  def: PermissionMode | null
  close: () => void
  done: (s: Session) => void
}) {
  const [perm, setPerm] = useState<'' | PermissionMode>('')
  const host = r.host.name
  const fast = fastOf(host, slot, r.session.workspace.projectId)
  return (
    <FormModal
      title={t('handoff.title', { target: `${slot.agent} · ${slotLabel(host, slot, r.session.workspace.projectId)}` })}
      label={t('handoff.go')}
      close={close}
      submit={async (v) => {
        done(
          await call(host, 'session.handoff', {
            session: r.session.id,
            agent: slot.agent,
            ...(slot.model && { model: slot.model }),
            ...(slot.effort && { effort: slot.effort }),
            ...(fast && { fast: true }),
            ...(perm && { permission: perm }),
            ...(v.prompt && { prompt: v.prompt }),
          }),
        )
      }}
    >
      <p className="dim">{t('handoff.note')}</p>
      <input
        name="prompt"
        autoFocus
        maxLength={8000}
        placeholder={t('handoff.prompt')}
      />
      <div className="frow">
        {t('common.permission')}{' '}
        <span className="chips">
          <PermChip
            value={perm}
            set={setPerm}
            def={def}
          />
        </span>
      </div>
    </FormModal>
  )
}

export function ImportModal({
  call,
  hosts,
  host: init,
  close,
  done,
}: {
  call: Client['call']
  hosts: string[]
  host: string
  close: () => void
  done: (host: string, s: Session) => void
}) {
  const [host, setHost] = useState(init)
  const [agent, setAgent] = useState<AgentKind>('claude')
  const [perm, setPerm] = useState<'' | PermissionMode>('')
  const def = defaultPerm(useHostSettings(call, host, null), agent, false)
  return (
    <FormModal
      title={t('modal.import')}
      label={t('modal.importBtn')}
      close={close}
      submit={async (v) => {
        done(
          host,
          await call(host, 'session.import', { agent, ...(perm && { permission: perm }), agentSessionId: v.id! }),
        )
      }}
    >
      <div className="frow">
        {t('common.host')}{' '}
        <span className="chips">
          <Chip
            value={host}
            onChange={setHost}
            options={hosts.map((h) => ({ value: h, label: h }))}
          />
        </span>
      </div>
      <div className="frow">
        {t('common.agent')}{' '}
        <span className="chips">
          <Chip
            value={agent}
            onChange={setAgent}
            options={AGENT_CHOICES}
          />
        </span>
      </div>
      <label>
        {t('common.sessionId')}{' '}
        <input
          name="id"
          className="mono"
          required
          autoFocus
          placeholder={t('modal.sessionIdPlaceholder')}
        />
      </label>
      <div className="frow">
        {t('common.permission')}{' '}
        <span className="chips">
          <PermChip
            value={perm}
            set={setPerm}
            def={def}
          />
        </span>
      </div>
    </FormModal>
  )
}

// Folders of q's directory part on host (fs.list), filtered by the rest; shared by the add-project and move pickers.
function useFolders(call: Client['call'], host: string, q: string) {
  const cut = q.lastIndexOf('/')
  const valid = q.startsWith('/') || q.startsWith('~')
  const dir = !valid ? '~/' : cut < 0 ? '~' : q.slice(0, cut + 1)
  const tail = !valid ? q : cut < 0 ? '' : q.slice(cut + 1)
  const [ls, setLs] = useState<{ host: string; dir: string; r?: Result<'fs.list'>; err?: string } | null>(null)
  useEffect(() => {
    let live = true
    call(host, 'fs.list', { path: dir }).then(
      (r) => live && (homes.set(host, r.home), setLs({ host, dir, r })),
      (e) => live && setLs({ host, dir, err: msg(e) }),
    )
    return () => void (live = false)
  }, [host, dir])
  const cur = ls?.host === host && ls.dir === dir ? ls : null
  const items = (cur?.r?.dirs ?? [])
    .filter((d) => shownDir(tail, d))
    .map((d) => ({ id: d.name, label: `${d.name}/`, badge: d.git ? 'git' : undefined, git: d.git }))
  const empty = cur?.err ? <span className="err">{cur.err}</span> : cur ? t('pick.noDirs') : t('common.loading')
  // The parent of dir, or "" while home is unknown.
  const d = dir.replace(/\/$/, '')
  const base = d === '~' ? (cur?.r?.home ?? '') : d
  const up = base && `${parent(base)}/`.replace('//', '/')
  return { valid, dir, tail, cur, items, empty, up }
}

// Folder picker over fs.list on any connected host. The input is the path; the list shows the folders of
// its directory part, filtered by the rest.
export function AddProject({
  call,
  host,
  q,
  set,
  add,
  close,
}: {
  call: Client['call']
  host: string
  q: string
  set: (host: string, q: string) => void
  add: (host: string, path: string) => Promise<void>
  close: () => void
}) {
  const { valid, dir, tail, cur, items, empty, up } = useFolders(call, host, q)
  const [busy, setBusy] = useState(false)
  const target = (tail ? q : dir).replace(/(.)\/$/, '$1')
  const git = tail ? cur?.r?.dirs.find((d) => d.name === tail)?.git : cur?.r?.git
  const home = target === '~' || target === cur?.r?.home // the whole home folder: offered, not the obvious click
  const h = state.hosts.find((x) => x.name === host)
  const shortcuts = [
    ...new Set(
      ['~/', ...(prefs().recentDirs[host] ?? []), ...(h?.projects.map((p) => parent(p.path)) ?? [])].map((p) =>
        p === '~/' ? p : `${tilde(host, p).replace(/\/$/, '')}/`,
      ),
    ),
  ].slice(0, 8)
  const go = (path: string) => {
    if (busy) return
    setBusy(true)
    add(host, path).catch((e) => (notifyError(e), setBusy(false)))
  }
  const keepFocus = (e: React.MouseEvent) => e.preventDefault() // chips leave the caret in the path input
  return (
    <Dialog
      className="picker"
      onClose={close}
    >
      <h3>{t('modal.addProject')}</h3>
      <div className="chips">
        {state.hosts.map((x) => (
          <button
            key={x.name}
            className={`chip${x.name === host ? ' on' : ''}`}
            disabled={!x.connected}
            onMouseDown={keepFocus}
            onClick={() => set(x.name, '~/')}
          >
            {x.name}
            {x.connected ? '' : ` · ${t('common.disconnected')}`}
          </button>
        ))}
      </div>
      <div className="chips small">
        {shortcuts.map((s) => (
          <button
            key={s}
            className="chip"
            onMouseDown={keepFocus}
            onClick={() => set(host, s)}
          >
            {s}
          </button>
        ))}
      </div>
      <PickList
        items={items}
        q={q}
        setQ={(v) => set(host, v)}
        filter={tail}
        placeholder="~/code/repo"
        empty={empty}
        onPick={(x) => (x.git ? go(dir + x.id) : set(host, `${dir}${x.id}/`))}
        onKey={(e, sel) => {
          const atEnd = e.currentTarget.selectionStart === q.length
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !sel)) (e.preventDefault(), valid && go(target))
          else if ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'ArrowRight' && atEnd && sel)) {
            e.preventDefault()
            if (sel) set(host, `${dir}${sel.id}/`)
          } else if (e.key === 'Backspace' && !tail && atEnd && valid) (e.preventDefault(), up && set(host, up))
        }}
      />
      {cur?.r?.truncated && <div className="dim small">{t('pick.truncated')}</div>}
      <div className="actions">
        <button
          className={home ? '' : 'primary'}
          disabled={busy || !valid}
          onClick={() => go(target)}
        >
          {busy ? '…' : t('pick.add', { path: target })}
        </button>
        <span className="dim small">{git === undefined ? '' : git ? t('pick.gitNote') : t('pick.folderNote')}</span>
      </div>
      <div className="dim small">{t('pick.keys')}</div>
    </Dialog>
  )
}

// New workspace: a new branch (name, branch), an existing branch (local or origin's, fetched first), an open
// PR or a ticket, picked from a filtered list. A branch, PR or ticket some workspace already has opens that one instead.
// A ticket's workspace opens with the ticket as its new chat's draft (filled); breakdown: a draft to break it into
// tickets instead, in the ticket's workspace if one has it.
export type WsParams = { mode: WorkspaceMode; name?: string; branch?: string; pr?: number; label?: string }
export function NewWorkspace({
  client,
  host,
  p,
  ticket,
  close,
  create,
  jump,
  filled,
}: {
  client: Client
  host: string
  p: Project
  ticket?: Ticket
  close: () => void
  create: (v: WsParams) => Promise<Workspace>
  jump: (w: Workspace) => void
  filled: (w: Workspace, x: Ticket, breakdown: boolean) => void
}) {
  const [mode, setMode] = useState<WorkspaceMode>(p.git ? 'worktree' : 'folder')
  const [src, setSrc] = useState<'new' | 'branch' | 'pr' | 'ticket'>(ticket && p.git ? 'ticket' : 'new')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [breakdown, setBreakdown] = useState(false)
  const [br, setBr] = useState<Result<'project.branches'> | null>(null)
  const pre = useRef(ticket?.key ?? '') // the preselected ticket's filter, once
  useEffect(() => {
    setQ(pre.current)
    pre.current = ''
    if (src === 'branch' && !br)
      client
        .call(host, 'project.branches', { project: p.id, fetch: true })
        .then(setBr, (e) => setBr({ local: [], remote: [], error: msg(e) }))
    if (src === 'pr') void loadPrs(client, host, p.id)
    if (src === 'ticket') void loadTickets(client.tickets.list, p.origin ?? '')
  }, [src])
  const go = (v: Omit<WsParams, 'mode'>, x?: Ticket) => {
    if (busy) return
    setBusy(true)
    create({ mode, ...v }).then(
      (w) => (close(), x && filled(w, x, breakdown)),
      (e) => (notifyError(e), setBusy(false)),
    )
  }
  const wss =
    state.hosts.find((h) => h.name === host)?.workspaces.filter((w) => w.projectId === p.id && !w.archivedAt) ?? []
  const hasFolder = wss.some((w) => w.mode === 'folder')
  const open = (w: Workspace) => (close(), jump(w))
  const list = state.prs.get(key(host, p.id))
  const held = (b: string) => wss.find((w) => w.branch === b)
  const inWs = (w?: Workspace) => (w ? t('pr.inWs', { name: wsLabel(w) }) : undefined)
  const branches = br
    ? [
        ...br.local.map((b) => ({ b, hint: t('modal.local') })),
        ...br.remote.filter((b) => !br.local.includes(b)).map((b) => ({ b, hint: t('modal.origin') })),
      ].map(({ b, hint }) => ({ id: `${hint}/${b}`, label: b, hint, b, badge: inWs(held(b)) }))
    : []
  const prs = (list?.prs ?? [])
    .filter((x) => x.state === 'open')
    .map((x) => ({
      id: String(x.number),
      label: `#${x.number} ${x.title}`,
      hint: `${x.head} · ${x.author}`,
      x,
      badge: inWs(wss.find((w) => prOf([x], w.branch, w.createdAt))) ?? (x.draft ? t('pr.state.draft') : undefined),
    }))
  const tl = state.tickets.get(p.origin ?? '')
  const ticketWs = (x: Ticket) => wss.find((w) => ticketKey(w.branch) === x.key)
  // the preselected one even where this project's listing lacks it (Start work picked the project)
  const tickets = [
    ...(tl?.tickets ?? []),
    ...(ticket && !tl?.tickets.some((x) => x.key === ticket.key) ? [ticket] : []),
  ].map((x) => ({
    id: x.key,
    label: `${x.key} ${x.title}`,
    hint: `${x.state} · ${x.tracker}`,
    x,
    badge: inWs(ticketWs(x)),
  }))
  const tree = mode === 'worktree'
  return (
    <Dialog
      className={`form-modal${tree && src !== 'new' ? ' picker' : ''}`}
      aria-busy={busy}
    >
      <h3>{t('modal.newWs', { name: p.name })}</h3>
      <div className="frow">
        {t('common.mode')}
        <Seg
          value={mode}
          onChange={setMode}
          options={[
            {
              value: 'worktree',
              label: t('modal.worktree'),
              disabled: !p.git,
              title: p.git ? undefined : t('modal.notGit'),
            },
            {
              value: 'folder',
              label: t('modal.folderMode'),
              disabled: hasFolder,
              title: hasFolder ? t('modal.exists') : undefined,
            },
          ]}
        />
      </div>
      {tree && (
        <div className="frow">
          {t('modal.source')}
          <Seg
            value={src}
            onChange={setSrc}
            options={[
              { value: 'new', label: t('modal.src.new') },
              { value: 'branch', label: t('modal.src.branch') },
              { value: 'pr', label: t('modal.src.pr') },
              { value: 'ticket', label: t('modal.src.ticket') },
            ]}
          />
        </div>
      )}
      {tree && src === 'branch' ? (
        <>
          {br?.error && <div className="banner warn">{br.error}</div>}
          <PickList
            items={branches}
            q={q}
            setQ={setQ}
            placeholder={t('modal.filterBranches')}
            empty={br ? t('modal.noBranches') : t('common.loading')}
            onPick={(x) => (held(x.b) ? open(held(x.b)!) : go({ branch: x.b }))}
          />
          <div className="dim small">{t('modal.srcKeys')}</div>
        </>
      ) : tree && src === 'pr' ? (
        <>
          <PickList
            items={prs}
            q={q}
            setQ={setQ}
            placeholder={t('modal.filterPrs')}
            empty={
              list?.error ? <span className="err">{list.error}</span> : list ? t('modal.noPrs') : t('common.loading')
            }
            onPick={({ x }) => {
              const w = wss.find((w) => prOf([x], w.branch, w.createdAt))
              w ? open(w) : go({ pr: x.number })
            }}
          />
          <div className="dim small">{t('modal.srcKeys')}</div>
        </>
      ) : tree && src === 'ticket' ? (
        <>
          {tl?.error && <div className="banner warn">{tl.error}</div>}
          <PickList
            items={tickets}
            q={q}
            setQ={setQ}
            placeholder={t('modal.filterTickets')}
            empty={tl?.unset ? t('modal.noTrackers') : tl ? t('modal.noTickets') : t('common.loading')}
            onPick={({ x }) => {
              const w = ticketWs(x)
              // Linear's own branch name links the PR to it; else <branchPrefix>eng-123-title
              w
                ? (open(w), breakdown && filled(w, x, true))
                : go(
                    {
                      ...(x.branch ? { branch: x.branch } : { name: slugOf(x) }),
                      ...(x.title.trim() && { label: x.title.slice(0, 100) }),
                    },
                    x,
                  )
            }}
          />
          <label className="check">
            <input
              type="checkbox"
              checked={breakdown}
              onChange={(e) => setBreakdown(e.target.checked)}
            />{' '}
            {t('modal.breakdown')}
          </label>
          <div className="dim small">{t('modal.ticketKeys')}</div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const v = Object.fromEntries([...new FormData(e.currentTarget)].map(([k, x]) => [k, String(x).trim()]))
            go({ ...(v.name && { name: v.name }), ...(tree && v.branch && { branch: v.branch }) })
          }}
        >
          <label>
            {t('common.name')}{' '}
            <input
              name="name"
              autoFocus
              placeholder={mode === 'folder' ? p.name : t('common.optional')}
            />
          </label>
          {tree && (
            <label>
              {t('common.branch')}{' '}
              <input
                name="branch"
                className="mono"
                placeholder="duckdock/<name>"
              />
            </label>
          )}
          <div className="actions">
            <button
              type="button"
              disabled={busy}
              onClick={close}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="primary"
              disabled={busy}
            >
              {busy ? '…' : t('modal.create')}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  )
}

// The move dialog's folder field: path input plus the target host's folders; picking one enters it.
function FolderPick({
  call,
  host,
  q,
  set,
}: {
  call: Client['call']
  host: string
  q: string
  set: (q: string) => void
}) {
  const { valid, dir, tail, items, empty, up } = useFolders(call, host, q)
  return (
    <PickList
      items={items}
      q={q}
      setQ={set}
      filter={tail}
      placeholder="~/code/repo"
      empty={empty}
      onPick={(x) => set(`${dir}${x.id}/`)}
      onKey={(e, sel) => {
        const atEnd = e.currentTarget.selectionStart === q.length
        if ((e.key === 'Tab' && !e.shiftKey && sel) || (e.key === 'ArrowRight' && atEnd && sel))
          (e.preventDefault(), set(`${dir}${sel.id}/`))
        else if (e.key === 'Backspace' && !tail && atEnd && valid && up) (e.preventDefault(), set(up))
      }}
    />
  )
}

// Move a worktree workspace to another connected host (serve runs move.ts). The project there: one with the same
// origin, a clone, or a folder added as a project; a branch that diverged there can be overwritten or renamed.
// done's warnings: what the copy lacks there (secrets, chat env left behind), for the toast.
export function MoveModal({
  client,
  host,
  w,
  to: init,
  close,
  done,
}: {
  client: Client
  host: string
  w: Workspace
  to?: string
  close: () => void
  done: (host: string, w: Workspace, warnings: string[]) => void
}) {
  const others = state.hosts.filter((x) => x.connected && x.name !== host).map((x) => x.name)
  const [to, setTo] = useState(init ?? others[0] ?? '')
  const [info, setInfo] = useState<{ to: string; origin: string | null; matches: Project[]; missing: string[] } | null>(
    null,
  )
  const [how, setHow] = useState<'match' | 'clone' | 'add'>('match')
  const [pick, setPick] = useState<ProjectId | ''>('')
  const [url, setUrl] = useState('')
  const [path, setPath] = useState('')
  const [chats, setChats] = useState(true)
  const [browse, setBrowse] = useState(false)
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState('')
  const [err, setErr] = useState('')
  const [diverged, setDiverged] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setInfo(null)
    setDiverged(null)
    void Promise.all([
      client.call(host, 'workspace.status', { id: w.id }).then(
        (s) => s.origin ?? null,
        () => null,
      ),
      client.call(host, 'settings.get', { project: w.projectId }).then(
        (v) => secretNames(v.effective),
        (): string[] => [],
      ),
      client.call(to, 'secret.list', {}).then(
        (l) => l.map((x) => x.name),
        (): string[] => [],
      ),
    ]).then(async ([origin, names, have]) => {
      const matches = origin ? await client.call(to, 'project.match', { origin }).catch((): Project[] => []) : []
      if (!live) return
      setInfo({ to, origin, matches, missing: names.filter((n) => !have.includes(n)) })
      setHow(matches.length ? 'match' : origin ? 'clone' : 'add')
      setPick(matches.length === 1 ? matches[0]!.id : '')
      setUrl(origin ?? '')
      setPath(
        cloneDir(
          origin
            ?.replace(/\.git$/, '')
            .split(/[/:]/)
            .pop() || w.name,
        ),
      )
    })
    return () => void (live = false)
  }, [to])
  const cur = info?.to === to ? info : null
  async function go(onDiverged?: 'overwrite' | 'rename') {
    setBusy(true)
    setLog('')
    setErr('')
    if (!onDiverged) setDiverged(null) // a refused overwrite still offers rename
    try {
      let project = pick
      const dest = path.replace(/(.)\/$/, '$1') // picked folders end in /
      if (how !== 'match') {
        // Kept as a match: a retry after a diverged branch must not clone again.
        const p =
          how === 'clone'
            ? await client.call(to, 'project.clone', { url, path: dest })
            : await client.call(to, 'project.add', { path: dest })
        setInfo((x) => x && { ...x, matches: [...x.matches.filter((m) => m.id !== p.id), p] })
        setHow('match')
        setPick((project = p.id))
      }
      if (!project) throw new Error('no project picked') // ready requires one: never thrown
      const r = await client.moveWorkspace(
        host,
        to,
        { workspace: w.id, project, chats, ...(onDiverged && { onDiverged }) },
        setLog,
      )
      if ('diverged' in r) setDiverged(r.diverged)
      else
        return done(to, r.workspace, [
          ...(r.missingSecrets.length
            ? [t('move.secretsShort', { host: to, names: r.missingSecrets.join(', ') })]
            : []),
          ...(r.envDropped.length ? [t('move.envDropped', { names: r.envDropped.join(', ') })] : []),
        ])
    } catch (e) {
      setErr(msg(e))
    }
    setBusy(false)
  }
  const ready = !!cur && (how === 'match' ? !!pick : how === 'clone' ? !!url && !!path : !!path)
  return (
    <Dialog
      className="form-modal move"
      aria-busy={busy}
    >
      <h3>{t('move.title', { name: wsLabel(w) })}</h3>
      <div className="frow">
        {t('move.host')}{' '}
        <span className="chips">
          <Chip
            value={to}
            onChange={setTo}
            options={others.map((h) => ({ value: h, label: h }))}
          />
        </span>
      </div>
      {!cur ? (
        <div className="dim">{t('common.loading')}</div>
      ) : (
        <>
          <div className="frow">
            {t('move.project')}
            <Seg
              value={how}
              onChange={setHow}
              options={[
                { value: 'match', label: t('move.how.match'), disabled: !cur.matches.length },
                { value: 'clone', label: t('move.how.clone'), disabled: !cur.origin },
                { value: 'add', label: t('move.how.add') },
              ]}
            />
          </div>
          {!cur.matches.length && (
            <div className="dim small">
              {cur.origin ? t('move.noMatch', { host: to, origin: cur.origin }) : t('move.noOrigin', { host: to })}
            </div>
          )}
          {how === 'match' && (
            <span className="chips">
              {cur.matches.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`chip${p.id === pick ? ' on' : ''}`}
                  onClick={() => setPick(p.id)}
                  title={p.path}
                >
                  {p.name} <span className="dim">{tilde(to, p.path)}</span>
                </button>
              ))}
            </span>
          )}
          {how === 'clone' && (
            <label>
              {t('move.url')}{' '}
              <input
                className="mono"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
          )}
          {how !== 'match' && (
            <div className="frow">
              {t('move.path', { host: to })}
              <button
                type="button"
                className="small"
                aria-expanded={browse}
                onClick={() => setBrowse(!browse)}
              >
                {t(browse ? 'move.browseHide' : 'move.browse')}
              </button>
            </div>
          )}
          {how !== 'match'
            && (browse ? (
              <FolderPick
                call={client.call}
                host={to}
                q={path}
                set={setPath}
              />
            ) : (
              <input
                className="mono"
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder="~/code/repo"
                aria-label={t('move.path', { host: to })}
              />
            ))}
          <label className="check">
            <input
              type="checkbox"
              checked={chats}
              onChange={(e) => setChats(e.target.checked)}
            />{' '}
            {t('move.chats')}
          </label>
          {cur.missing.length > 0 && (
            <div className="banner warn">{t('move.secrets', { host: to, names: cur.missing.join(', ') })}</div>
          )}
          <p className="dim small">{t('move.note')}</p>
        </>
      )}
      {diverged && (
        <div className="banner warn stack">
          {t('move.diverged', { branch: diverged, host: to })}
          <div className="actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => go('rename')}
            >
              {t('move.rename', { branch: diverged })}
            </button>
            <Confirm
              label={t('move.overwrite')}
              danger
              act={() => go('overwrite')}
            />
          </div>
        </div>
      )}
      {log && <pre className="log">{log}</pre>}
      {err && <div className="banner err">{err}</div>}
      <div className="actions">
        <button
          type="button"
          disabled={busy}
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || !ready || !!diverged}
          onClick={() => go()}
        >
          {busy ? '…' : t('move.go')}
        </button>
      </div>
    </Dialog>
  )
}

// The host a link may open through (OpenAsk's first choice, Open links' "host"): a remote one; none from a paired
// device, which opens links in its own browser.
export const linkVia = (host?: string) => (host && host !== 'local' && !isRemote ? host : undefined)
// The ask before a link opens: through its host (remote only), the system browser, or onto the clipboard. Each choice
// has its letter; Esc cancels.
export function OpenAsk({
  url,
  host,
  pty,
  go,
  close,
}: {
  url: string
  host?: string
  pty?: number
  go: (how: 'host' | 'system' | 'copy') => void
  close: () => void
}) {
  const opts = [
    ...(host ? [['host', 'h', t('open.viaHost', { host })] as const] : []),
    ['system', 'b', t('open.system')] as const,
    ['copy', 'c', t('open.copy')] as const,
  ]
  const pick = (how: 'host' | 'system' | 'copy') => (close(), go(how))
  return (
    <Dialog
      className="open-ask"
      onClose={close}
      onKeyDown={(e) => {
        const o = !e.metaKey && !e.ctrlKey && !e.altKey && opts.find((x) => x[1] === letter(e))
        if (o) (e.preventDefault(), pick(o[0]))
        else if (e.key === 'Escape') (e.preventDefault(), close()) // only the ask: what is under it stays
      }}
    >
      <b>{t(pty === undefined ? 'open.title' : 'open.loginTitle')}</b>
      <p className="mono url">{url}</p>
      {host && <small className="dim">{t(pty === undefined ? 'open.hostNote' : 'open.loginNote', { host })}</small>}
      <div className="actions">
        <button onClick={close}>{t('common.cancel')}</button>
        {opts.map(([how, k, label], i) => (
          <button
            key={how}
            autoFocus={i === 0}
            className={i === 0 ? 'primary' : ''}
            onClick={() => pick(how)}
          >
            {label} <kbd>{k}</kbd>
          </button>
        ))}
      </div>
    </Dialog>
  )
}

// deploy's errors lead with the ssh argv ("ssh -o … box uname -sm: ssh: Could not resolve …"): the reason only.
export const sshReason = (e: string) =>
  (e.startsWith('ssh ') && e.includes(': ') ? e.slice(e.indexOf(': ') + 2) : e).replace(/^ssh: /, '')

// Add host: an alias from ~/.ssh/config, or a New host whose block goes into duckdock's ssh_config. Check connection
// before; serve deploys on Add, its log under Details and a failure's reason above it.
export function AddHost({ client, close }: { client: Client; close: () => void }) {
  const [list] = useLoad(() => client.sshAliases(), [])
  const [keys] = useLoad(() => client.sshKeys(), [])
  const [mode, setMode] = useState<'config' | 'new'>('config')
  const [q, setQ] = useState('')
  const [sel, setSel] = useState('')
  const [raw, setRaw] = useState('Host ')
  const [expert, setExpert] = useExpert()
  const [check, startCheck, resetCheck] = useCheck()
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState('')
  const [err, setErr] = useState('')
  const isNew = mode === 'new',
    aliases = list ?? []
  const ok = isNew ? !Object.keys(formErrors(raw, { taken: (n) => aliases.some((a) => a.alias === n) })).length : !!sel
  const name = isNew ? aliasOf(raw) : sel,
    st = check && checkState(check)
  const picked = aliases.find((a) => a.alias === sel)
  const runCheck = () => {
    setErr('')
    startCheck(
      (step, signal) => client.checkSsh(isNew ? { raw } : { alias: sel }, step, signal),
      (e) => setErr(msg(e)),
    )
  }
  const add = () => {
    setBusy(true)
    setLog('')
    setErr('')
    client
      .addHost(name, (s) => setLog((l) => l + s + (s.endsWith('\n') ? '' : '\n')), isNew ? raw : undefined)
      .then(
        () => (notify(t('host.addedToast', { host: name }), 'ok'), close()),
        (e) => (setBusy(false), setErr(msg(e))),
      )
  }
  const ql = q.trim().toLowerCase(),
    shown = aliases.filter((a) => !ql || `${a.alias} ${a.user ?? ''}@${a.hostname ?? ''}`.toLowerCase().includes(ql))
  return (
    <Dialog
      className="add-host"
      aria-labelledby="add-host-t"
      aria-busy={busy}
    >
      <div className="dlg-head">
        <h3 id="add-host-t">
          {t('host.title')}
          <span className="grow" />
          <IconButton
            icon="x"
            label={`${t('settings.close')} (esc)`}
            disabled={busy}
            onClick={close}
          />
        </h3>
        <div className="dlg-row">
          <Seg
            value={mode}
            label={t('host.source')}
            onChange={(m) => (setMode(m), resetCheck(), setErr(''))}
            options={[
              { value: 'config', label: t('host.fromConfig') },
              { value: 'new', label: t('host.new') },
            ]}
          />
          <span className="grow" />
          <span className="dlg-src">{t(isNew ? 'host.writes' : 'host.reads')}</span>
        </div>
      </div>
      <div className="dlg-body">
        {isNew ? (
          <HostForm
            raw={raw}
            set={(r) => (setRaw(r), resetCheck())}
            aliases={aliases}
            keys={keys ?? []}
            expert={expert}
          />
        ) : !list ? (
          <Empty>{t('common.loading')}</Empty>
        ) : !aliases.length ? (
          <div className="empty-box">
            <b>{t('host.noConfig')}</b>
            <span className="small">{t('host.noConfigNote')}</span>
            <button
              className="sm"
              onClick={() => setMode('new')}
            >
              <Icon
                name="plus"
                size={12}
              />
              {t('host.new')}
            </button>
          </div>
        ) : (
          <>
            <div className="search-box">
              <Icon
                name="search"
                size={13}
              />
              <input
                autoFocus
                value={q}
                placeholder={t('host.filter')}
                aria-label={t('host.filter')}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => (setQ(e.target.value), setSel(''), resetCheck())}
              />
            </div>
            {shown.length ? (
              <div
                className="alias-list"
                role="listbox"
                aria-label={t('host.listLabel')}
              >
                {shown.map((a) => (
                  <button
                    key={a.alias}
                    className="alias"
                    role="option"
                    aria-selected={sel === a.alias}
                    disabled={a.added}
                    onClick={() => (setSel(a.alias), resetCheck(), setErr(''))}
                  >
                    <span
                      className="radio"
                      aria-hidden="true"
                    />
                    <span className="who">
                      <span className="nm">{a.alias}</span>
                      <span className="addr">
                        {a.user}@{a.hostname}:{a.port}
                      </span>
                    </span>
                    <span className="tags">
                      {a.added && <span className="badge">{t('host.added')}</span>}
                      {a.jump && (
                        <span
                          className="badge mono via"
                          title={`ProxyJump ${a.jump}`}
                        >
                          <Icon
                            name="server"
                            size={10}
                          />
                          {t('host.via', { host: a.jump })}
                        </span>
                      )}
                      {a.identity && (
                        <span
                          className="key"
                          title={`IdentityFile ${a.identity}`}
                          aria-label={`IdentityFile ${a.identity}`}
                        >
                          <Icon
                            name="key"
                            size={13}
                          />
                        </span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="empty-box">
                <b>{t('host.noMatch', { q: q.trim() })}</b>
                <span className="small">{t('host.noMatchNote')}</span>
              </div>
            )}
            <p className="foot-note">{t('host.footNote')}</p>
          </>
        )}
        {check && (
          <CheckList
            c={check}
            alias={name}
            term={isNew ? cmdOf(raw) : `ssh ${sel}`}
            identity={isNew ? formOf(raw).key : picked?.identity}
            dialog
          />
        )}
        {err && <div className="banner warn">{t('modal.addHostFailed', { host: name, why: sshReason(err) })}</div>}
        {(log || (err && busy)) && (
          <details open={busy}>
            <summary className="dim small">
              <Chev />
              {t('modal.details')}
            </summary>
            <pre className="log">
              {log}
              {err && <span className="err">{err}</span>}
            </pre>
          </details>
        )}
      </div>
      <div className="actions">
        {isNew && (
          <label className="expert-t">
            <Switch
              checked={expert}
              onChange={(e) => setExpert(e.target.checked)}
            />
            {t('host.expert')}
          </label>
        )}
        <span className="grow" />
        <button
          className="ghost"
          disabled={busy}
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <button
          disabled={!ok || st === 'run' || busy}
          onClick={runCheck}
        >
          {st === 'run' ? (
            <>
              <span className="spin" />
              {t('host.checking')}
            </>
          ) : (
            <>
              <Icon
                name="refresh"
                size={12}
              />
              {t('host.check')}
            </>
          )}
        </button>
        <button
          className="primary"
          disabled={!ok || st === 'run' || st === 'fail' || busy}
          onClick={add}
        >
          {busy ? (
            <>
              <span className="spin" />
              {t('modal.deploying')}
            </>
          ) : (
            t('host.addDeploy')
          )}
        </button>
      </div>
    </Dialog>
  )
}

// The keymap: the commands with a key, then the keys that are no command.
export function Keymap({
  cmds,
  close,
}: {
  cmds: { id: string; key?: string; bare?: string; label: string }[]
  close: () => void
}) {
  return (
    <Dialog
      className="keymap"
      onClose={close}
    >
      <h3>
        {t('keys.title')}
        <IconButton
          icon="x"
          label={`${t('settings.close')} (esc)`}
          onClick={close}
        />
      </h3>
      <dl>
        {cmds
          .filter((c) => c.key || c.bare)
          .map((c) => (
            <Fragment key={c.id}>
              <dt>
                <kbd>{kbd(c.key) ?? c.bare}</kbd>
              </dt>
              <dd>{c.label}</dd>
            </Fragment>
          ))}
        {(
          [
            [`${MOD}1…9`, 'keys.ws'],
            [`${SLOT_KEY}1…8`, 'keys.slot'],
            [`${ALT}↑ ${ALT}↓`, 'keys.switch'],
            [`${MOD}${ALT}↓`, 'keys.nextApproval'],
            ['y n a', 'keys.approve'],
            ['esc', 'keys.back'],
            [`${MOD}F`, 'keys.settingsSearch'],
            [`${MOD}S`, 'keys.settingsSave'],
          ] as const
        ).map(([k, m]) => (
          <Fragment key={k}>
            <dt>
              <kbd>{k}</kbd>
            </dt>
            <dd>{t(m)}</dd>
          </Fragment>
        ))}
      </dl>
      <p className="dim small">{t(MAC ? 'keys.noteMac' : 'keys.note')}</p>
    </Dialog>
  )
}

// Recent notices, newest first.
export function Notices({ close }: { close: () => void }) {
  return (
    <Dialog
      className="notices"
      onClose={close}
    >
      <h3>{t('cmd.notices')}</h3>
      {!notices().length ? (
        <p className="dim">{t('notices.empty')}</p>
      ) : (
        <ul className="notice-log">
          {notices()
            .toReversed()
            .map((x) => (
              <li
                key={x.id}
                className={x.level}
              >
                <span className="dim small mono">{new Date(x.ts).toLocaleTimeString()}</span> {x.text}
                {x.count > 1 && <span className="badge">×{x.count}</span>}
              </li>
            ))}
        </ul>
      )}
    </Dialog>
  )
}

// A view's failed build (ViewState.log, hostd's redacted tail).
export function ViewLog({ title, log, close }: { title: string; log: string; close: () => void }) {
  return (
    <Dialog
      className="notices"
      onClose={close}
    >
      <h3>{title}</h3>
      <pre className="log">{log}</pre>
      <div className="actions">
        <button
          type="button"
          className="primary"
          autoFocus
          onClick={close}
        >
          {t('labs.done')} <kbd>esc</kbd>
        </button>
      </div>
    </Dialog>
  )
}

// Each switch saves at once, into the prefs file the TUI shares.
export function Labs({ close }: { close: () => void }) {
  const on = hostBrowsing().labs
  return (
    <Dialog
      className="labs"
      onClose={close}
    >
      <h3>{t('labs.title')}</h3>
      <p className="dim">{t('labs.note')}</p>
      <div className="labs-list">
        {LABS.map((id) => (
          <div
            key={id}
            className="lab-row"
          >
            <div className="grow">
              <b>{t(`labs.${id}`)}</b> <span className="lab-tag">beta</span>
              <small className="dim">{t(`labs.${id}.note`)}</small>
            </div>
            <Switch
              name={`lab-${id}`}
              aria-label={t(`labs.${id}`)}
              checked={on.includes(id)}
              onChange={(e) => setLinks({ labs: e.target.checked ? [...on, id] : on.filter((x) => x !== id) })}
            />
          </div>
        ))}
      </div>
      <div className="actions">
        <button
          type="button"
          className="primary"
          autoFocus
          onClick={close}
        >
          {t('labs.done')} <kbd>esc</kbd>
        </button>
      </div>
    </Dialog>
  )
}

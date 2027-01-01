/** @jsxImportSource react */
// The Factory page: one field that gives the factory a task or asks its foreman, what needs the human, what goes on, what
// is put off and what got done, over every connected host's list. What it says and offers is client/factory/page.ts's;
// here is what is open, and the presses. Its blocks are task.tsx, ask.tsx, said.tsx and details.tsx.
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { type Given, giveTask } from '../../client/factory/field.ts'
import { gateAct } from '../../client/factory/gate.ts'
import { keepers, useLineTalk } from '../../client/factory/line-talk.ts'
import { calm, chatOn, factoryPage, type PageAct, type PageDo, type PageOn, press } from '../../client/factory/page.ts'
import { readFactory, useFactoryLists } from '../../client/factory/reads.ts'
import { factoryScreen, haltLine, projectName, type ScreenProject } from '../../client/factory/screen.ts'
import { trimDollars } from '../../client/look.ts'
import { picksOf, useItemDrafts } from '../../client/scope.ts'
import { connectedHosts, msg, state, ticketIdOf } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { Duration } from '../../lib/time.ts'
import type { Session } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { links } from '../chat/markdown.tsx'
import { isRemote } from '../tauri.ts'
import { Chev } from '../ui/icons.tsx'
import { type Anchor, Menu, type MenuItems, Select } from '../ui/menu.tsx'
import { ConfirmDialog, IconButton } from '../ui/ui.tsx'
import { Ask } from './ask.tsx'
import { Said } from './said.tsx'
import { askOf, needCard, type TaskActs, taskRow } from './task.tsx'

export interface Enqueue {
  host: string
  project: string
  key: string
} // host, project: "" when not settled
type SetUp = (host: string, project?: string) => void // no project: the host's and the app's factory settings

type On = PageOn & { menu: PageAct[] }
// The last answer stays under the field for a while: it may offer a step.
const SAID = Duration.Hour

export function Factory({
  client,
  pre,
  item,
  nav,
  openChat,
  openTicket,
  setUp,
}: {
  client: WsClient
  pre?: Enqueue // a ticket that the field opens with
  item?: string // the task to open: host/project/key
  nav?: ReactNode
  openChat: (host: string, s: Session) => void
  openTicket: (id: string) => void // by its ticketId
  setUp: SetUp
}) {
  const [proj, setProj] = useState(''), // the project picked (host/id), '' all
    [open, setOpen] = useState(item ?? ''), // whose details show
    [folds, setFolds] = useState({ off: false, done: false }),
    [saying, setSaying] = useState<{ k: string; ask: string; act: PageAct } | null>(null),
    [menu, setMenu] = useState<{ x: On; at: Anchor } | null>(null),
    [sure, setSure] = useState<{ x: On; act: PageAct } | null>(null),
    [busy, setBusy] = useState<ReadonlySet<string>>(new Set()), // whose presses are under way; 'ask': the field's
    [told, setTold] = useState({ ok: '', err: '' }), // what the last press did
    drafts = useItemDrafts(),
    box = useRef<HTMLDivElement>(null)
  const up = connectedHosts(),
    lists = useFactoryLists(client, up)
  const s = factoryScreen(
    lists,
    {
      connected: up,
      projectsOf: (h) => state.hosts.find((x) => x.name === h)?.projects ?? [],
      sessionsOf: (h) => state.hosts.find((x) => x.name === h)?.sessions ?? [],
    },
    { project: proj },
  )
  const { every, projects } = s,
    page = factoryPage(s, Date.now()),
    lines = every.filter((p) => p.config),
    quiet = calm(page)
  useEffect(() => void (proj && !every.some((p) => `${p.host}/${p.id}` === proj) && setProj('')), [proj, every.length])
  // after a press its host's list again; another host's comes with that host's push
  const reread = (host?: string) =>
    up.forEach((h) => void ((!host || h === host) && readFactory(client.call, h).catch(() => {})))
  const run = async (k: string, f: () => Promise<unknown>, done = '', host?: string) => {
    setBusy((b) => new Set(b).add(k))
    try {
      await f()
      setTold({ ok: done, err: '' })
    } catch (e) {
      setTold({ ok: '', err: msg(e) })
      throw e
    } finally {
      setBusy((b) => new Set([...b].filter((x) => x !== k)))
      reread(host)
    }
  }

  // the foreman of every host that leads a line
  const talk = useLineTalk(
      client.call,
      up.filter((h) => lines.some((p) => p.host === h)),
      lines.map((p) => `${p.id}/${JSON.stringify(p.config?.foreman)}`).join(),
      reread,
    ),
    last = talk.v?.lines.at(-1),
    mute = !talk.v
      ? undefined
      : talk.v.off
        ? t('factory.chat.off')
        : talk.v.spent
          ? t('factory.chat.spent', { usd: trimDollars(talk.v.maxUsd) })
          : undefined

  const sessionsOf = (host: string) => state.hosts.find((h) => h.name === host)?.sessions ?? []
  const hostOf = (x: PageOn) => x.p?.host ?? x.other!.host
  const places = {
    chat: (x: PageOn) => {
      const c = chatOn(sessionsOf(hostOf(x)), x)
      if (c) openChat(hostOf(x), c)
    },
    ticket: (x: PageOn) => openTicket(ticketIdOf(x.p!.host, x.p!.id, x.i!.key)),
    pr: (x: PageOn) => links.git(x.i!.pr!.url, x.p!.host),
    settings: (x: PageOn) => setUp(hostOf(x), x.p?.id ?? x.other!.project),
  }
  // Carries a press out; true: it went through.
  const go = (x: On, act: PageAct, d: PageDo) => {
    if ('open' in d) return Promise.resolve(places[d.open](x))
    if (busy.has(x.k)) return Promise.reject(new Error('busy')) // typed words stay in their field
    return run(x.k, () => press(client.call, x, d), act.done, hostOf(x)).then(() => setSaying(null))
  }
  // a write batch goes with the rows that the human left checked
  const doOf = (x: On, act: PageAct): PageDo =>
    act.id === 'go' && x.i?.writes ? { told: gateAct(x.i, 'go', picksOf(drafts[x.k], x.i.run), undefined) } : act.go('')
  const pressed = (x: On, act: PageAct) => {
    if (act.words)
      setSaying((w) =>
        w?.k === x.k && w.ask === askOf(x) && w.act.id === act.id ? null : { k: x.k, ask: askOf(x), act },
      )
    else if (act.sure) setSure({ x, act })
    else void go(x, act, doOf(x, act)).catch(() => {})
  }
  const acts: TaskActs<On> = {
    press: pressed,
    say: (x, act, words) => go(x, act, act.go(words)),
    toggle: (k) => setOpen((o) => (o === k ? '' : k)),
    more: (x, at) => setMenu({ x, at }),
    changed: () => reread(),
  }
  const withChat = (x: On): MenuItems => {
    const can = x.menu.filter((a) => a.id !== 'chat' || chatOn(sessionsOf(hostOf(x)), x)),
      places = can.filter((a) => ['chat', 'ticket', 'pr'].includes(a.id)),
      rest = can.filter((a) => !places.includes(a)),
      one = (a: PageAct) => ({ label: a.label, title: a.tip, danger: a.danger, act: () => pressed(x, a) })
    return [...places.map(one), ...(places.length && rest.length ? [null] : []), ...rest.map(one)]
  }
  // A section's rows; a task that a link leads to opens its section.
  const model = (k: string) => ({ client, busy, saying, open: open === k, drafts })
  const rows = (xs: readonly (typeof page.doing)[number][]) => xs.map((x) => taskRow(x, model(x.k), acts))
  const found = [...page.needs, ...page.doing, ...page.queue, ...page.off, ...page.ideas, ...page.done].some(
    (x) => x.k === item,
  )
  useEffect(() => {
    if (!item || !found) return
    setOpen(item)
    const has = (xs: readonly { k: string }[]) => xs.some((x) => x.k === item)
    setFolds((f) => ({ off: f.off || has([...page.off, ...page.ideas]), done: f.done || has(page.done) }))
    const x = setTimeout(() =>
      [...(box.current?.querySelectorAll('[data-k]') ?? [])]
        .find((e) => e.getAttribute('data-k') === item)
        ?.scrollIntoView({ block: 'nearest' }),
    )
    return () => clearTimeout(x)
  }, [item, found])

  const halt = (on: boolean) =>
    void run('halt', () =>
      haltLine((host, project, on) => client.call(host, 'factory.halt', { project, on }), projects, on),
    ).catch(() => {})
  const home = projects.find((p) => p.config) ?? projects[0],
    settings = () => (home ? setUp(home.host, home.id) : up[0] && setUp(up[0]))
  const fields = pre?.project
    ? every.filter((p) => p.id === pre.project && (!pre.host || p.host === pre.host))
    : projects
  const give = (f: Given, p: ScreenProject) => {
    let key = ''
    return run(
      'ask',
      async () =>
        (key = await giveTask(client.call, f, p, (d, origin) => client.tickets.create(d, origin).then((r) => r.key))),
      '',
      p.host,
    ).then(() => setTold({ ok: t('factory.page.took', { key }), err: '' }))
  }
  const fold = (id: 'off' | 'done', title: string, n: number, body: () => ReactNode) =>
    n > 0 && (
      <section className="fp-sec">
        <h2>
          <button
            type="button"
            className="fp-fold"
            aria-expanded={folds[id]}
            onClick={() => setFolds({ ...folds, [id]: !folds[id] })}
          >
            {title} <span className="fp-count">{n}</span>
            <Chev />
          </button>
        </h2>
        {folds[id] && body()}
      </section>
    )
  const empty = !up.length ? t('foreman.noHosts') : s.none ? t('factory.emptyHow') : ''
  return (
    <section
      className="work factory"
      aria-label={t('factory.title')}
    >
      <header
        className="topbar gap-3"
        data-tauri-drag-region
      >
        {nav}
        <h1 className="title">{t('factory.title')}</h1>
        {every.length > 1 && (
          <Select
            label={t('factory.projects')}
            value={proj}
            onChange={setProj}
            options={[
              { value: '', label: t('factory.page.all') },
              ...every.map((p) => ({ value: `${p.host}/${p.id}`, label: projectName(every, p) })),
            ]}
          />
        )}
        <span className="grow" />
        {lines.length > 0 && (
          <>
            <span className="fp-money">{page.week}</span>
            <IconButton
              icon={page.stopped ? 'play' : 'pause'}
              label={t(page.stopped ? 'factory.page.resumeAll' : 'factory.page.pause')}
              disabled={busy.has('halt')}
              data-pause
              onClick={() => halt(!page.stopped)}
            />
          </>
        )}
        {up.length > 0 && (
          <IconButton
            icon="settings"
            label={t('factory.settings')}
            onClick={settings}
          />
        )}
      </header>
      {page.stopped && (
        <div
          className="fp-stop"
          role="status"
        >
          <span className="grow">{t('factory.page.paused')}</span>
          <button
            type="button"
            className="btn sm solid"
            disabled={busy.has('halt')}
            onClick={() => halt(false)}
          >
            {t('factory.page.resumeAll')}
          </button>
        </div>
      )}
      <div className="fp-body">
        <div
          className="fp-page"
          ref={box}
        >
          {empty ? (
            <div className="fp-quiet">
              <p>{empty}</p>
              {s.none && (
                <button
                  type="button"
                  className="btn solid"
                  onClick={settings}
                >
                  {t('factory.setUpLine')}
                </button>
              )}
            </div>
          ) : (
            <>
              <Ask
                first={pre?.key}
                projects={fields}
                busy={busy.has('ask') || talk.busy}
                mute={mute}
                give={give}
                ask={(text) => {
                  setTold({ ok: '', err: '' })
                  return talk.ask(text).then((ok) => ok || Promise.reject(new Error(talk.err)))
                }}
                setUp={() => (pre?.project ? setUp(pre.host || up[0]!, pre.project) : settings())}
              />
              <div
                className="fp-told ok"
                role="status"
              >
                {told.ok}
              </div>
              {(told.err || talk.err) && (
                <div
                  className="err"
                  role="alert"
                >
                  {told.err || talk.err}
                </div>
              )}
              {last && Date.now() - last.ts < SAID && (
                <Said
                  x={last}
                  far={
                    isRemote
                    && !!keepers(
                      talk.v!.by.map((x) => x.host),
                      last,
                    ).length
                  }
                  off={!!mute}
                  busy={talk.busy}
                  again={() => void talk.ask(last.ask, last)}
                  answer={(a) => {
                    const p = every.find((y) => y.id === a.project)
                    if (p) setOpen(`${p.host}/${p.id}/${a.key}`)
                  }}
                  scope={
                    lines.length > 1
                      ? ((p) => (p ? `${projectName(lines, p)}.` : t('factory.chat.keep.all')))(
                          lines.find((p) => p.id === last.order?.project),
                        )
                      : ''
                  }
                  act={(a) => void talk.act(last, a)}
                />
              )}
              {page.needs.length > 0 ? (
                <section className="fp-sec">
                  <h2>
                    {t('factory.page.needs')} <span className="fp-count">{page.needs.length}</span>
                  </h2>
                  {page.needs.map((n) => needCard(n, model(n.k), acts))}
                </section>
              ) : (
                <div className="fp-quiet">
                  <h2>{quiet.title}</h2>
                  {quiet.text && <p>{quiet.text}</p>}
                </div>
              )}
              {page.doing.length + page.queue.length > 0 && (
                <section className="fp-sec">
                  <h2>
                    {t(page.stopped ? 'factory.page.stopped' : 'factory.page.doing')}{' '}
                    <span className="fp-count">{page.doing.length}</span>
                  </h2>
                  {rows(page.doing)}
                  {page.queue.length > 0 && <h3 className="fp-sub">{t('factory.page.next')}</h3>}
                  {rows(page.queue)}
                </section>
              )}
              {fold('off', t('factory.page.off'), page.off.length + page.ideas.length, () => (
                <>
                  {rows(page.off)}
                  {page.ideas.length > 0 && <h3 className="fp-sub">{t('factory.page.ideas')}</h3>}
                  {rows(page.ideas)}
                </>
              ))}
              {fold('done', t('factory.page.done'), page.done.length, () => rows(page.done))}
            </>
          )}
        </div>
      </div>
      {menu && (
        <Menu
          anchor={menu.at}
          items={withChat(menu.x)}
          close={() => setMenu(null)}
        />
      )}
      {sure && (
        <ConfirmDialog
          text={sure.act.sure!.text}
          label={sure.act.sure!.label}
          act={() => void go(sure.x, sure.act, sure.act.go('')).catch(() => {})}
          close={() => setSure(null)}
        />
      )}
    </section>
  )
}

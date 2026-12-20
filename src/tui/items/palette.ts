import { decisionRow, type journal } from '../../client/decisions.ts'
import { AGENT_NAME, MARK_LOOK, markGlyph } from '../../client/look.ts'
import { mcpText } from '../../client/look.ts'
import { run } from '../../client/notices.ts'
import { portUrl } from '../../client/ports.ts'
import { peekPorts } from '../../client/scope.ts'
import { find, hitPath, ago, lastActive, fuzzy } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { McpTrouble } from '../../protocol.ts'
import { type Chat } from '../hooks/use-chat.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { type Slash } from '../hooks/use-slash.ts'
import { type Ctx, type Binding, KEYS, keyText, SLASH, helpKeys } from '../keys.ts'
import { wsId } from '../nav.ts'
import { type ViewsLab } from '../views-lab.ts'
import { C } from '../views.tsx'
import { updateItems, type Ver, type VerActs, verItems } from './host.ts'
import { type Cur, type Item } from './pop.ts'

// The palette: every chat and workspace, best match first (store.ts find; nothing typed: the ones waiting first),
// and the actions: the focused panel's verbs (with their key) and duckdock's / commands. Nothing typed: the chats
// first. An action whose words hold the query comes before the chats, which match loosely.
export function paletteItems(
  {
    q,
    ctx,
    also,
    evs,
    cur,
    now,
    live,
    msgs = [],
  }: {
    q: string
    msgs?: Item[] // the message hits' group (items/search.ts messageRows), after the chats
    ctx: Ctx
    also: Ctx | undefined
    evs: Chat['evs']
    cur: Cur | undefined
    now: number
    live: (b: Binding) => boolean
  },
  {
    ACT,
    setFilter,
    tabTo,
    pickWs,
    focusOn,
    dump,
    viewsOf,
    openP,
    rebuildP,
    unlisted,
    desc,
    slashRun,
    decisions,
    mcp,
    openLink,
  }: {
    ACT: Record<string, (id?: string) => unknown>
    dump: (seq: number) => void
    slashRun: (name: string) => void
    decisions: () => void // the factory's decisions journal (decisionItems)
    openLink: (url: string) => void // as a chat's link opens (use-links.ts): through the chat's host, or forwarded
    mcp: (server: McpTrouble) => void // the open chat's MCP server: started again, or signed in to (Session.mcp)
  } & Pick<Nav, 'setFilter' | 'tabTo' | 'pickWs' | 'focusOn'>
    & Pick<ViewsLab, 'viewsOf' | 'openP' | 'rebuildP'>
    & Pick<Slash, 'unlisted' | 'desc'>,
): Item[] {
  const found = find(q.toLowerCase())
  const hits = (q ? found : [...found.filter((x) => x.session), ...found.filter((x) => !x.session)]).map((x): Item => ({
    left: hitPath(x),
    glyph: x.mark ? [markGlyph(x.mark, x.ask), C[MARK_LOOK[x.mark].role]] : [' ', C.dim],
    right: x.session
      ? `${AGENT_NAME[x.session.agent]} ${ago(now - lastActive(x.host.name, x.session))}`
      : t('common.workspace'),
    fg: x.mark === 'input' ? C[MARK_LOOK.input.role] : undefined,
    run: () => (setFilter(null), x.session ? tabTo(x.key) : (pickWs(wsId(x.host.name, x.ws.id)), focusOn('ws'))),
  }))
  const keyed = KEYS.filter(
    (b) => b.footer && (b.ctx.includes(ctx) || (!!also && b.ctx.includes(also))) && live(b) && ACT[b.id],
  ) // not the composer's own (send, newline)
  const omitted = evs?.findLast((e) => e.omitted)
  const acts: Item[] = [
    ...(omitted ? [{ left: t('tui.openOmitted'), right: omitted.omitted!, run: () => dump(omitted.seq) }] : []),
    ...(cur?.session.mcp ?? []).map((x) => ({
      left: `${t(mcpText(x), { name: x.name })} · ${t(x.state === 'auth' ? 'mcp.signIn' : 'mcp.restart')}`,
      right: 'MCP',
      fg: C.warn,
      run: () => mcp(x),
    })),
    ...keyed.map((b) => ({ left: t(b.desc ?? b.label), right: keyText(b), run: () => ACT[b.id]?.(b.keys[0]) })),
    // the open chat's workspace's listening ports, a port an item (the app's workspace menu's)
    ...(cur
      ? peekPorts(cur.host.name, cur.session.workspace.id).map((p) => ({
          left: t('menu.openListening', { port: p.port }),
          right: p.name,
          run: () => openLink(portUrl(p)),
        }))
      : []),
    // the open chat's workspace's views, by name (the app's palette's)
    ...(cur
      ? viewsOf(cur.host.name, cur.session.workspace.projectId).flatMap((name): Item[] => {
          const h = cur.host.name,
            ws = cur.session.workspace
          return [
            {
              left: t('view.cmd', { name }),
              right: '/views',
              run: () => void run(openP(h, { workspace: ws.id, name })),
            },
            {
              left: t('view.cmdRebuild', { name }),
              right: '/views',
              run: () => void run(rebuildP(h, { workspace: ws.id, name })),
            },
          ]
        })
      : []),
    ...Object.entries(SLASH)
      .filter(([, id]) => !keyed.some((b) => b.id === id) && !unlisted(id, q))
      .map(([name, id]) => ({ left: desc(id), right: `/${name}`, run: () => slashRun(name) })),
    { left: t('cmd.decisions'), right: '', run: decisions },
  ]
  const ql = q.toLowerCase(),
    has = (x: Item) => `${x.left} ${x.right}`.toLowerCase().includes(ql)
  return ql
    ? [
        ...acts.filter(has),
        ...hits,
        ...msgs,
        ...acts.filter((x) => !has(x) && fuzzy(ql, `${x.left} ${x.right}`.toLowerCase())),
      ]
    : [...hits, ...acts]
}
// The decisions journal (client/decisions.ts journal), newest first: a row a decisionLine (the CLI's), its project
// and host on the right.
export const decisionItems = (
  rows: Awaited<ReturnType<typeof journal>>,
  project: (host: string, id: string) => string,
): Item[] =>
  rows.length
    ? rows.map((r) => {
        const { line, where } = decisionRow(r, project(r.host, r.d.project))
        return { left: line, right: where, keep: true }
      })
    : [{ left: t('pal.decisionsNone'), right: '', fg: C.dim, sticky: true, keep: true }]
// A cheat sheet: the focused context's keys (those that act now, enter runs one), the other contexts', then
// anywhere's (global and the main view's, runnable too); each binding once, under the first section that shows it.
export function helpItems(
  {
    ctx,
    also,
    host,
    live,
    update,
  }: { ctx: Ctx; also: Ctx | undefined; host?: string; live: (b: Binding) => boolean } & Ver,
  { ACT, selfUpdate, check }: { ACT: Record<string, (id?: string) => unknown> } & VerActs,
): Item[] {
  const first: Ctx = ctx === 'main' ? (also ?? 'chats') : ctx,
    seen = new Set<Binding>()
  // A binding with a keyless twin of its id (newWs's chats-layout label): live picks one of the two in every section.
  const twin = (b: Binding) => KEYS.some((x) => x !== b && x.id === b.id && (!x.keys.length || !b.keys.length))
  const name = (c: Ctx) => (c === 'chats' ? t('tui.h.message') : c === 'global' ? t('tui.h.anywhere') : t(`tui.p.${c}`))
  return [
    ...verItems({ host }),
    ...(
      [first, ...(['chats', 'ws', 'changes', 'scripts'] as const).filter((c) => c !== first), 'global'] as Ctx[]
    ).flatMap((c) => {
      const here = c === first || c === 'global'
      const rows = (
        c === 'global' ? [...helpKeys(KEYS, 'global'), ...helpKeys(KEYS, 'main')] : helpKeys(KEYS, c)
      ).filter(
        ({ b }) =>
          (c === 'global' || b.ctx.includes(c))
          && !seen.has(b)
          && ((c !== first && !twin(b)) || live(b))
          && !!seen.add(b),
      )
      return rows.length
        ? [
            { left: `── ${name(c)} ──`, right: '', fg: C.text },
            ...rows.map(({ b, keys }) => ({
              left: `${keys.padEnd(7)} ${t(b.desc ?? b.label)}`,
              right: '',
              ...(here && { run: () => ACT[b.id]?.(b.keys[0]) }),
            })),
          ]
        : []
    }),
    { left: `── ${t('tui.h.popups')} ──`, right: '', fg: C.text }, // every popup's grammar
    ...(
      [
        ['abc', 'tui.h.pop0'],
        ['↑↓', 'tui.h.pop1'],
        ['enter', 'tui.h.pop2'],
        ['esc', 'tui.h.pop3'],
        ['esc esc', 'tui.h.pop4'],
      ] as const
    ).map(([k, d]) => ({ left: `${k.padEnd(7)} ${t(d)}`, right: '' })),
    ...updateItems({ update }, { selfUpdate, check }),
  ]
}

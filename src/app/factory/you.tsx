/** @jsxImportSource react */
// The Factory page's YOU strip: an entry for each item that waits for the human, one a project for a release's sign-off,
// then the entries on no item (a repeated cause, a chat's approval, broken settings…): as many as Needs you counts. An
// act that needs no words is the entry's button, else Answer opens its card. The foreman's page lists the same entries.
import { heldBy } from '../../client/factory/held-by.ts'
import { short } from '../../client/factory/lane.ts'
import { type factoryScreen, failing, questionOf, signoffText } from '../../client/factory/screen.ts'
import { t } from '../../i18n/index.ts'
import {
  type FactoryAct,
  type GateVerdict,
  needOf,
  perKind,
  type ProjectId,
  type Session,
  type SessionId,
} from '../../protocol.ts'
import type { Tok } from './floor.tsx'
import type { FactoryProject } from './parts.tsx'

// Its key, the action (board code), its question in a line, its one button; k: the card it opens.
type You = {
  k: string
  key: string
  pc?: string
  action: string
  q: string
  btn: { label: string; act: () => unknown }
  where?: string // project · host
  fail?: boolean // it waits for you on a failure (a failed review, a dispute, a run back from its limits)
  ts?: number // since when
  open?: () => void // its key's click, else its card
}
type YouModel = Pick<ReturnType<typeof factoryScreen>, 'signoffs' | 'others'> & {
  mine: Tok[] // the items that wait
  projects: FactoryProject[]
  pc: Map<FactoryProject, string> // each project's colour
  forms: Set<string> // the entries with a form here, by k
  chatIn: (host: string, id: SessionId) => Session | undefined
}
type YouActions = {
  open: (k: string) => void
  toForeman: (k: string) => void
  verdict: (x: Tok, v: GateVerdict) => unknown
  call: (x: Tok, a: FactoryAct) => () => unknown
  signoff: (p: FactoryProject) => { label: string; act: () => unknown }
  openRelease: (p: FactoryProject) => void
  openChat: (host: string, s: Session) => void
  openProject: (host: string, id: ProjectId) => void
  where: (p: FactoryProject) => string
}

export function yousOf(
  { mine, signoffs, others, projects, pc, forms, chatIn }: YouModel,
  { open, toForeman, verdict, call, signoff, openRelease, openChat, openProject, where }: YouActions,
): You[] {
  const answer = (k: string) => ({ label: t('factory.you.open'), act: () => open(k) })
  return [
    ...mine.map((x): You => {
      const { p, i } = x,
        n = needOf(i),
        held = heldBy(x),
        card = () => (held ? { label: t('factory.you.open'), act: () => toForeman(x.k) } : answer(x.k))
      // the one click of what it waits for; a kind that needs words or a choice opens its card
      const btn =
        n
        && perKind(
          {
            question: card,
            dispute: card,
            approval: card,
            step: card,
            hold: card,
            go: () => (i.writes ? card() : { label: t('factory.enqueue'), act: () => verdict(x, 'go') }),
            watch: card,
            merge: () => ({ label: t('factory.accept.sha', { sha: short(i.sha!) }), act: call(x, { do: 'sign' }) }),
          },
          n,
        )
      return {
        k: x.k,
        key: i.key,
        pc: x.pc,
        action: x.f.detail,
        q: held?.question ?? questionOf(x),
        where: where(p),
        btn: btn ?? card(),
        fail: failing(i),
        ts: i.updatedAt,
      }
    }),
    ...signoffs.map((p): You => ({
      k: `${p.host}/${p.id}/signoff`,
      key: p.releases?.next ?? p.name,
      pc: pc.get(p),
      action: 'sign off',
      q: signoffText(p),
      where: where(p),
      btn: signoff(p),
      open: () => openRelease(p),
    })),
    ...others.map((e): You => {
      const p = projects.find((p) => p.host === e.host && p.id === e.project),
        chat = e.what === 'approval' && chatIn(e.host, e.chat.id)
      const btn = chat
        ? { label: t('work.openChat'), act: () => openChat(e.host, chat) }
        : forms.has(e.k)
          ? answer(e.k)
          : { label: t('factory.settingsOpen'), act: () => openProject(e.host, e.project) } // no form here: its settings do not read
      return {
        k: e.k,
        key: e.key,
        pc: p && pc.get(p),
        action: e.what,
        q: e.q,
        where: p ? where(p) : e.host,
        btn,
        open: btn.act,
        ...(e.what === 'cause' && { ts: e.cause.updatedAt }),
        ...(e.what === 'offer' && { ts: e.offer.updatedAt }),
      }
    }),
  ].sort((a, b) => +!!b.fail - +!!a.fail || (a.ts ?? Infinity) - (b.ts ?? Infinity)) // a failure's first, then the oldest
}

// all: every entry, else the first alone with the count of the rest.
export const youStrip = (
  { yous, all }: { yous: You[]; all: boolean },
  { open, toggle }: { open: (k: string) => void; toggle: () => void },
) =>
  yous.length > 0 && (
    <div
      className="vstack"
      role="region"
      aria-label={t('factory.you.title')}
    >
      {(all ? yous : yous.slice(0, 1)).map((y, n) => (
        <div
          key={y.k}
          className="decision"
          data-you={y.key}
        >
          <div className="decision-head">
            <b>
              <button
                className="link mono"
                onClick={() => (y.open ? y.open() : open(y.k))}
              >
                {y.key}
              </button>
              {' · '}
              {y.action}
            </b>
            {y.where && <span className="meta">{y.where}</span>}
          </div>
          <span
            className="xs muted trunc"
            title={y.q}
          >
            {y.q}
          </span>
          <div className="decision-actions">
            <button
              className="btn accent sm"
              onClick={() => y.btn.act()}
            >
              {y.btn.label}
            </button>
            {n === 0 && yous.length > 1 && (
              // the count: the rest in place, and back
              <button
                className="btn ghost sm"
                aria-expanded={all}
                data-you-more
                onClick={toggle}
              >
                {t(all ? 'factory.you.less' : 'factory.you.count', { n: yous.length })}
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  )

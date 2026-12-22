import { type FactoryDecision, type Params, placeOf, type ProjectId, providerOf } from '../protocol.ts'
import { gateEnv } from './decide.ts'
import type { Asking, DecisionRow, Dispute } from './factory-store.ts'
import type { Deps } from './factory.ts'

// The journal of decisions, the week cap's count, and what an eval of the decide model runs on.
export function createJournal(cx: Deps) {
  const { db, flip, get, raw, settings, store } = cx
  // The spent of the runs that a rule or the decide model let go in the last 7 days (the log's rows; a key renamed by
  // its ticket took them along).
  const weekSpent = (project: ProjectId) =>
    store
      .goesSince(project, Date.now() - 7 * 86_400_000)
      .reduce((t, l) => t + (store.spentOf(project, l.key, l.run) ?? 0), 0)
  // As shown: agents' text redacted again with today's secrets.
  const decisionOf = (d: DecisionRow): FactoryDecision => ({
    id: d.id,
    project: d.project,
    key: d.key,
    run: d.run,
    subject: d.subject,
    matter: settings.redactStored(d.matter),
    verdict: d.verdict,
    reason: d.reason && settings.redactStored(d.reason),
    text: d.text && settings.redactStored(d.text),
    by: d.by,
    watch: d.watch ? JSON.parse(d.watch) : null,
    outcome: d.outcome,
    watchUsd: d.watch_usd,
    ts: d.ts,
    updatedAt: d.updated_at,
    ...(d.revises && { revises: d.revises }),
    ...(d.question && { question: d.question, p: d.p! }),
  })
  // The item while the matter still waits there (the proposal at the gate, that dispute or question open), else null.
  const openOf = (d: Pick<DecisionRow, 'project' | 'key' | 'run' | 'subject' | 'at'>) => {
    const r = get(d.project, d.key)
    if (!r || r.run !== d.run) return null
    if (d.subject === 'gate') return placeOf(r) === 'proposed' ? r : null
    if (d.subject === 'step') return null
    const m = placeOf(r) === 'build' ? r[d.subject === 'dispute' ? 'dispute' : 'asking'] : null,
      x: (Asking & Dispute) | null = m ? JSON.parse(m) : null
    return x?.ts === d.at && (d.subject === 'dispute' ? !x.verdict : x.to === 'human' && r.answer == null) ? r : null
  }
  // The decide model's env (decide.ts gateEnv).
  const modelEnv = (project: ProjectId, title: string) => gateEnv(settings, db, raw, project, title)
  // An eval's model: the spec with its provider's host model pinned (typesafe → typesafe:<model>), so a host model change
  // drops admission. ponytail: the provider's url is not in it; a url change with the same model name keeps admission.
  const pinned = (spec: string) => {
    const m = spec.includes(':') ? undefined : providerOf(settings.get({}).host.decision, spec)?.model
    return m ? `${spec}:${m}` : spec
  }
  return {
    api: {
      // The journal, newest first, searched as shown (redacted).
      decisions(p: Params<'factory.decisions'>): FactoryDecision[] {
        const limit = p.limit ?? 200,
          q = p.query?.trim().toLowerCase() ?? ''
        return store
          .decisionsOf(p.project)
          .map(decisionOf)
          .filter(
            (d) =>
              !q
              || [d.key, d.subject, d.verdict, d.reason, d.text, d.matter, d.by, d.outcome, d.watch?.reason].some((x) =>
                x?.toLowerCase().includes(q),
              ),
          )
          .slice(0, limit)
      },
      resume(p: Params<'factory.resume'>) {
        if (!db.project(p.project)) throw new Error(`no project ${p.project}`)
        flip(p.project, { paused: false, blocks: 0 })
        return {}
      },
    },
    weekSpent,
    modelEnv,
    pinned,
    decisionOf,
    openOf,
  }
}

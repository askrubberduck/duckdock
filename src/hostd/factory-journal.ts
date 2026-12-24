import type { FactoryDecision, Params, ProjectId } from '../protocol.ts'
import { gateEnv } from './decide.ts'
import type { DecisionRow } from './factory-store.ts'
import type { Deps } from './factory.ts'

// The journal of decisions and the week cap's count.
export function createJournal(cx: Deps) {
  const { db, flip, raw, settings, store } = cx
  // The spent of the runs that a rule let go in the last 7 days (the log's rows; a key renamed by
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
  })
  // A model's env (decide.ts gateEnv).
  const modelEnv = (project: ProjectId, title: string) => gateEnv(settings, db, raw, project, title)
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
        flip(p.project, { paused: false })
        return {}
      },
    },
    weekSpent,
    modelEnv,
  }
}

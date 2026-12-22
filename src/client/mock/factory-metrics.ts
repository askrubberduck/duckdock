// local's factory metrics on demo: the line's counts and the agents' routes, from the items alone.

import { FACTORY_ROUTE, rankRoute, placeOf, isEnd, hasPr } from '../../protocol.ts'
import type { FactoryDecision, Place } from '../../protocol.ts'
import { wilson } from '../../stats.ts'
import type { LineItem } from '../lane-fixture.ts'
import type { Deps, Handlers } from './index.ts'

export const createMetrics = (cx: Deps, fItems: LineItem[], fDecisions: FactoryDecision[]) =>
  ({
    // Only what the items show: the demo has no history to count from.
    'factory.metrics': (host, p) =>
      [...new Set(cx.call(host, 'factory.list', p).items.map((i) => i.project))].map((project) => {
        const its = fItems.filter((i) => i.project === project),
          n = (s: Place) => its.filter((i) => placeOf(i) === s).length
        const ds = fDecisions.filter((d) => d.project === project),
          fast = ds.filter((d) => d.question)
        const prs = its.filter((i) => hasPr(placeOf(i))).length,
          k = n('kept'),
          all = k + n('escaped'),
          [lo, hi] = wilson(k, all),
          usd = its.filter((i) => placeOf(i) === 'kept' || placeOf(i) === 'escaped').reduce((t, i) => t + i.costUsd, 0),
          days = p.days ?? 7
        return {
          project,
          days,
          closed: { kept: k, escaped: n('escaped'), closed: n('closed'), dropped: n('dropped') },
          held: all ? { k, n: all, lo, hi } : null,
          usdPerKept: k ? usd / k : null,
          fpy: { k, n: all },
          defects: { k: 0, n: all },
          // made up: the demo has no history
          lead: { n: 6, median: 95, p90: 410 },
          stays: [
            { place: 'proposed', n: 9, median: 230, p90: 1500 },
            { place: 'queued', n: 8, median: 30, p90: 95 },
            { place: 'build', n: 11, median: 6, p90: 21 },
            { place: 'review', n: 10, median: 5, p90: 12 },
            { place: 'pr', n: 6, median: 28, p90: 190 },
            { place: 'hold', n: 4, median: 12, p90: 240 },
          ],
          limited: { k: 0, n: all },
          humanMin: 0,
          inWindow: n('window'),
          // all of it today, the days before empty
          daily: Array.from({ length: Math.ceil(days) }, (_, d) =>
            d === Math.ceil(days) - 1
              ? { kept: k, usd, fpy: { k, n: all }, humanMin: 0 }
              : { kept: 0, usd: 0, fpy: { k: 0, n: 0 }, humanMin: 0 },
          ),
          released: its.filter((i) => i.release).length,
          reinspects: 0,
          rounds: { prs, n: prs },
          // as hostd's journalSince, the demo's without advice or evals
          decisions: {
            decide: new Set(
              fast.filter((d) => d.outcome === 'applied').map((d) => `${d.key} ${d.run} ${d.subject} ${d.matter}`),
            ).size,
            you: ds.filter((d) => d.by === 'human').length,
            shadow: fast.filter((d) => d.outcome === 'shadow').length,
            usd: fast.reduce((t, d) => t + d.watchUsd, 0),
          },
          // made up too
          ...(fast.length && {
            decide: {
              model: fast[0]!.by.replace(/^decide:/, ''),
              questions: [
                { q: 'one_task', k: 19, n: 20, admitted: true, stops: 3, allow: 0, refuse: 0, undecided: 1 },
                { q: 'clear', k: 18, n: 20, admitted: false, stops: 4, allow: 1, refuse: 1, undecided: 0 },
              ],
            },
          }),
        }
      }),
    // From the items ended now, by kind and builder agent (the default model): the demo has no history.
    'factory.route': (host, p) =>
      [...new Set(cx.call(host, 'factory.list', p).items.map((i) => i.project))].map((project) => {
        const ended = fItems.filter((i) => i.project === project && i.agent && isEnd(placeOf(i)))
        return {
          project,
          days: FACTORY_ROUTE.days,
          minN: FACTORY_ROUTE.minN,
          reviewers: [
            { agent: 'codex' as const, model: null, judged: 9, passed: 6, missed: 1 },
            { agent: 'claude' as const, model: null, judged: 4, passed: 3, missed: 0 },
          ], // made up, as the times
          auto: false,
          kinds: [...new Set(ended.map((i) => i.kind))].map((kind) => ({
            kind,
            ...rankRoute(
              [...new Set(ended.filter((i) => i.kind === kind).map((i) => i.agent!))].map((agent) => {
                const of = ended.filter((i) => i.kind === kind && i.agent === agent)
                return {
                  agent,
                  model: null,
                  k: of.filter((i) => placeOf(i) === 'kept' || placeOf(i) === 'accepted').length,
                  n: of.length,
                  usd: of.reduce((t, i) => t + i.costUsd, 0),
                }
              }),
              FACTORY_ROUTE.minN,
            ),
          })),
        }
      }),
  }) satisfies Partial<Handlers>

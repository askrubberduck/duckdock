// The demo project's pull requests, as GitHub keeps them, and the pr.* calls.
import { Duration } from '../../lib/time.ts'
import { checksSum, FORGES, forgeCan, HostError, isPrJob, NOT_PR_JOB, rerunPicks } from '../../protocol.ts'
import type { Method, PrCheck, PrDetail, ProjectId } from '../../protocol.ts'
import type { Deps, Handlers, Seed } from './index.ts'
import { DEMO_PRS, NO_GH, rid } from './seed.ts'

type PrData = Pick<PrDetail, 'body' | 'notes' | 'threads'>
const VIEWER = 'you'
const demoPr = (n: number) => DEMO_PRS.find((x) => x.number === n)
const noPr = (n: number) => `no pull requests found for ${n}`
const at = (min: number) => new Date(Date.now() - min * Duration.Minute).toISOString()

export function createPrs(cx: Deps, { demo }: Seed) {
  const { proj } = cx
  // as a port without the cap: the call refused, kind forge
  const can = (host: string, p: { project: ProjectId }, m: Method) => {
    const f = proj(host, p.project).forge
    if (f && !forgeCan(f, m)) throw new HostError('forge', `${FORGES[f.kind].name} cannot do ${m}`)
  }
  // pr.view's body, notes and threads by PR number, as GitHub keeps them: the PR edits change them. Times are fixed
  // when first read.
  const prData = new Map<number, PrData>()
  const prOf = (n: number) => {
    const x = demoPr(n)
    if (!x) throw new Error(noPr(n))
    const d: PrData = prData.get(n) ?? {
      body: `${x.title}.\n\n- **Why:** the logs had no request ids.\n- **How:** a \`requestId\` field on every line.\n\nRefs #${x.number - 1}.`,
      // newest first, as hostd sorts them
      notes: [
        { kind: 'comment', id: `IC_${n}_3`, author: VIEWER, at: at(1), body: 'Pushed a fix for the header.' },
        {
          kind: 'comment',
          id: `IC_${n}_2`,
          author: 'someone',
          at: at(2),
          body: 'Does this log the request body too?',
        },
        {
          kind: 'review',
          id: `PRR_${n}_1`,
          author: 'reviewer',
          at: at(20),
          body: 'Redact the `authorization` header before you log it.',
          review: 'changes',
        },
        { kind: 'review', id: `PRR_${n}_0`, author: 'lead', at: at(45), body: '', review: 'approved' },
      ],
      threads: [
        {
          id: `PRRT_${n}_1`,
          path: 'src/log.ts',
          line: 2, // the mock's own diff has it: the card shows in All changes
          hunk: '@@ -0,0 +1,3 @@\n+export function log(msg: string) {\n+  console.log(new Date().toISOString(), msg);',
          resolved: false,
          outdated: false,
          comments: [
            { id: `PRRC_${n}_1`, author: 'reviewer', at: at(20), body: 'This logs the `authorization` header.' },
            { id: `PRRC_${n}_2`, author: x.author, at: at(15), body: 'Right, I will drop it.' },
          ],
        },
      ],
    }
    prData.set(n, d)
    return { x, d }
  }
  const threadOf = (n: number, id: string) => {
    const t = prOf(n).d.threads.find((t) => t.id === id)
    if (!t) throw new Error(`Could not resolve to a node with the global id of '${id}'`)
    return t
  }
  // only the viewer's own comments, as GitHub allows
  const myNote = (n: number, id: string) => {
    const { d } = prOf(n)
    const i = d.notes.findIndex((m) => m.id === id && m.kind === 'comment')
    if (i < 0) throw new Error(`Could not resolve to a node with the global id of '${id}'`)
    if (d.notes[i]!.author !== VIEWER)
      throw new Error(`${VIEWER} does not have the correct permissions to execute \`UpdateIssueComment\``)
    return i
  }
  const reran = new Set<string>() // pr.rerun's checks, by host#project#number#url: pending from then on (no GitHub starts them)
  // The branch a workspace of an open PR takes.
  const branchOf = (project: ProjectId, n: number) => {
    const x = project === demo.id ? demoPr(n) : undefined
    if (!x) throw new Error(noPr(n))
    if (x.state !== 'open') throw new Error(`PR #${n} is ${x.state}`)
    return x.crossRepo ? `pr/${x.number}` : x.head
  }
  const api = {
    'pr.list': (host, p) => {
      if (host !== 'local') return { prs: [], error: NO_GH, fetchedAt: Date.now() }
      const x = proj(host, p.project)
      if (!x.git)
        return {
          prs: [],
          error: 'fatal: not a git repository (or any of the parent directories): .git',
          fetchedAt: Date.now(),
        }
      // a copy, as hostd's wire gives: the lists domain freezes what lands, and pr.ready edits DEMO_PRS
      // GitLab's stand-in lists the demo's PRs at its own URLs
      const kind = x.forge?.kind ?? 'github'
      return {
        prs:
          x.id === demo.id || kind === 'gitlab'
            ? structuredClone(DEMO_PRS).map((y) => ({
                ...y,
                forge: kind,
                // as hostd: the row's checks agree with the view's, a rerun's pending ones too
                ...(y.state === 'open' && {
                  checks: checksSum(cx.call(host, 'pr.view', { project: x.id, number: y.number }).checks),
                }),
                ...(kind === 'gitlab' && { url: `https://gitlab.com/me/legacy/-/merge_requests/${y.number}` }),
              }))
            : [],
        fetchedAt: Date.now(),
      }
    },
    'pr.view': (host, p) => {
      const f = proj(host, p.project).forge
      if (!demoPr(p.number))
        return {
          title: '',
          author: '',
          createdAt: '',
          body: '',
          labels: [],
          reviewers: [],
          checks: [],
          notes: [],
          threads: [],
          commits: [],
          files: [],
          viewer: '',
          error: noPr(p.number),
          fetchedAt: Date.now(),
        }
      const { x, d } = prOf(p.number)
      // the PR's Actions run, as GitHub links its jobs
      const job = (id: number) => x.url.replace(/pull\/\d+$/, `actions/runs/${7000 + x.number}/job/${id}`)
      const shown: PrCheck[] =
        x.checks === null
          ? []
          : [
              {
                name: 'test',
                state: x.checks === 'pending' ? 'pending' : x.checks,
                startedAt: at(3),
                ...(x.checks !== 'pending' && { completedAt: at(1) }),
                url: job(8000 + x.number),
                actions: true,
              },
              { name: 'Validate PR title', state: 'pass', startedAt: at(5), completedAt: at(4.9) },
              {
                name: 'lint',
                state: x.checks === 'fail' ? 'fail' : 'pass', // a failing PR fails two jobs: the list's shared ↻ and send
                startedAt: at(5),
                completedAt: at(4),
                url: job(9000 + x.number),
                actions: true,
              },
              { name: 'deploy preview', state: 'skipped' },
            ]
      const checks = shown.map((c): PrCheck => {
        // a port without log marks no check as having one
        if (c.actions && !forgeCan(f, 'pr.checkLog')) {
          const { actions: _, ...plain } = c
          c = plain
        }
        if (!reran.has(`${host}#${p.project}#${x.number}#${c.url}`)) return c
        const { completedAt: _, ...was } = c
        return { ...was, state: 'pending' }
      })
      const sha = (k: number) => `${x.number}${k}`.padEnd(40, 'a3f9')
      return {
        title: x.title,
        author: x.author,
        createdAt: at(24 * 60),
        body: d.body,
        labels: [
          { name: 'enhancement', color: 'a2eeef' },
          { name: 'logging', color: 'fbca04' },
        ],
        reviewers: [
          { login: 'lead', state: 'approved' },
          { login: 'reviewer', state: 'changes' },
          { login: 'someone', state: 'requested' },
        ],
        checks,
        notes: structuredClone(d.notes),
        threads: structuredClone(d.threads),
        // oldest first, as gh lists them
        commits: [
          { sha: sha(1), headline: `Start ${x.title.toLowerCase()}`, author: x.author, at: at(24 * 60) },
          { sha: sha(2), headline: 'Add a requestId field', author: x.author, at: at(60) },
          { sha: sha(3), headline: 'Drop the authorization header', author: x.author, at: at(10) },
        ],
        files: [
          { path: 'src/log.ts', added: 24, removed: 3 },
          { path: 'src/log.test.ts', added: 41, removed: 0 },
          { path: 'README.md', added: 2, removed: 1 },
        ],
        viewer: VIEWER,
        fetchedAt: Date.now(),
      }
    },
    // as hostd: the checks rerunPicks takes; a url must be a check of the PR's
    'pr.rerun': (host, p) => {
      can(host, p, 'pr.rerun')
      const v = cx.call(host, 'pr.view', { project: p.project, number: p.number })
      if (v.error) throw new Error(v.error)
      if (p.url && !isPrJob(v.checks, p.url)) throw new Error(NOT_PR_JOB)
      for (const c of rerunPicks(v.checks, p.url)) reran.add(`${host}#${p.project}#${p.number}#${c.url}`)
      return {}
    },
    'pr.ready': (host, p) => {
      can(host, p, 'pr.ready')
      const x = demoPr(p.number)
      if (!x?.draft) throw new Error(`PR #${p.number} is not a draft`)
      x.draft = false
      return {}
    },
    'pr.merge': (host, p) => {
      can(host, p, 'pr.merge')
      const x = demoPr(p.number)
      if (x?.state !== 'open' || x.draft) throw new Error(`PR #${p.number} is not open and ready`)
      Object.assign(x, { state: 'merged', mergedAt: at(0) })
      return {}
    },
    // as GitHub: every open layer up to it, or none when one of them is a draft
    'pr.mergeStack': (host, p) => {
      can(host, p, 'pr.mergeStack')
      const x = demoPr(p.number),
        st = x?.state === 'open' ? x.stack : undefined
      if (!st) throw new Error(`PR #${p.number} is not an open layer of a stack`)
      const merges = DEMO_PRS.filter(
        (y) => y.state === 'open' && y.stack?.number === st.number && y.stack.position <= st.position,
      )
      const draft = merges.find((y) => y.draft)
      if (draft) throw new Error(`PR #${draft.number} is a draft`)
      for (const y of merges) Object.assign(y, { state: 'merged', mergedAt: at(0) })
      // GitHub retargets the layer above onto the trunk
      const up = DEMO_PRS.find((y) => y.stack?.number === st.number && y.stack.position === st.position + 1)
      if (up) up.base = st.base
      return {}
    },
    // as hostd: GitHub refuses an unknown PR or id; noteEdit and noteDelete only the viewer's own comments
    'pr.edit': (host, p) => {
      can(host, p, 'pr.edit')
      if (p.title === undefined && p.body === undefined && p.base === undefined)
        throw new Error('title, body or base must be given')
      const { x, d } = prOf(p.number)
      if (p.title !== undefined) x.title = p.title
      if (p.base !== undefined) x.base = p.base
      if (p.body !== undefined) d.body = p.body
      return {}
    },
    'pr.comment': (host, p) => {
      can(host, p, 'pr.comment')
      prOf(p.number).d.notes.unshift({
        kind: 'comment',
        id: `IC_${rid()}`,
        author: VIEWER,
        at: at(0),
        body: p.body,
      })
      return {}
    },
    'pr.noteEdit': (host, p) => {
      can(host, p, 'pr.noteEdit')
      prOf(p.number).d.notes[myNote(p.number, p.id)]!.body = p.body
      return {}
    },
    'pr.noteDelete': (host, p) => {
      can(host, p, 'pr.noteDelete')
      prOf(p.number).d.notes.splice(myNote(p.number, p.id), 1)
      return {}
    },
    'pr.reply': (host, p) => {
      can(host, p, 'pr.reply')
      threadOf(p.number, p.thread).comments.push({
        id: `PRRC_${rid()}`,
        author: VIEWER,
        at: at(0),
        body: p.body,
      })
      return {}
    },
    'pr.resolve': (host, p) => {
      can(host, p, 'pr.resolve')
      threadOf(p.number, p.thread).resolved = p.resolved
      return {}
    },
    'pr.updateBranch': (host, p) => {
      can(host, p, 'pr.updateBranch')
      if (prOf(p.number).x.state !== 'open') throw new Error(`PR #${p.number} is not open`)
      return {}
    },
    'pr.close': (host, p) => {
      can(host, p, 'pr.close')
      const { x } = prOf(p.number)
      if (x.state === 'open') x.state = 'closed' // gh only warns on a closed one
      return {}
    },
    'pr.checkLog': (host, p) => {
      can(host, p, 'pr.checkLog')
      // a client of the mock is never an older one: no number, no PR to check by
      const v = p.number && cx.call(host, 'pr.view', { project: p.project, number: p.number })
      if (!v || !isPrJob(v.checks, p.url)) throw new Error(NOT_PR_JOB)
      return {
        tail: "test\tRun tests\t  FAIL  src/log.test.ts > adds a requestId to every line\ntest\tRun tests\t  AssertionError: expected undefined to be 'r-1'\ntest\tRun tests\t##[error]Process completed with exit code 1.",
      }
    },
  } satisfies Partial<Handlers>
  return { api, branchOf }
}

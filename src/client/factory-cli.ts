// `duckdock factory`: the factory line of one host (factory.* in protocol.ts). enqueue names a ticket: hostd reads it
// (text, kind, criteria, blockers), the human having read it in the tracker.
import {
  AGENTS,
  type AgentKind,
  type FactoryAct,
  type FactoryItem,
  type FactoryLesson,
  type FactoryLineView,
  type FactoryMetrics,
  type FactoryRoute,
  GATE_VERDICTS,
  type Method,
  type Params,
  waitIdOf,
  waitOf,
  whyText,
  placeOf,
  hasPr,
  nameOf,
  type Holds,
  type Walk,
} from '../protocol.ts'
import { HIDDEN } from '../settings-schema.ts'
import { termText } from './board.ts'
import { decisionLine } from './decisions.ts'

const USAGE = `usage: duckdock factory [--host H] list [project]
       duckdock factory [--host H] line <project> [KEY-1]
       duckdock factory [--host H] enqueue [--acceptor human] [--agent A] [--model M] <project> <KEY-1>
       duckdock factory [--host H] halt <project> on|off
       duckdock factory [--host H] resolve <project> <KEY-1> queued|dropped|pr|already|rerun|skip
       duckdock factory [--host H] escape <project> <KEY-1> <reason...>
       duckdock factory [--host H] settle <project> <KEY-1>
       duckdock factory [--host H] release-signoff <project> <sha>
       duckdock factory [--host H] gate <project> <KEY-1> ${GATE_VERDICTS.join('|')} [note...]
       duckdock factory [--host H] accept --wait ID <project> <KEY-1> accept|reject|seen|defect|not-defect|OUTCOME [note...]
       duckdock factory [--host H] dispute <project> <KEY-1> keep|drop [note...]
       duckdock factory [--host H] answer <project> <KEY-1> <text...>
       duckdock factory [--host H] decisions [project] [search...]
       duckdock factory [--host H] confirm <project> <decision-id> yes|no
       duckdock factory [--host H] resume <project>
       duckdock factory [--host H] watch-eval <project>
       duckdock factory [--host H] decide-eval <project>
       duckdock factory [--host H] lessons <project>
       duckdock factory [--host H] lesson <project> <id> approve|reject|retire [text...]
       duckdock factory [--host H] report [project] [--days N]
       duckdock factory [--host H] route [project]
       line shows the line, or the way of one ticket on it. With an error in the settings it exits with 1.
       --wait ID, before <project>, is the wait that list showed. accept needs it. OUTCOME is a word
       that list shows for the step. resolve, gate, dispute and answer
       take it too. Without it they answer the wait open now.`
const fail = (m = USAGE): never => (console.error(m), process.exit(2))
const share = (x: { k: number; n: number }) => `${x.k}/${x.n}`
const RESOLVE: Record<string, 'requeue' | 'drop' | 'toPr' | 'already' | 'rerun' | 'skip'> = {
  queued: 'requeue',
  dropped: 'drop',
  pr: 'toPr',
  already: 'already',
  rerun: 'rerun',
  skip: 'skip',
}
const gateVerdict = (s: string) => GATE_VERDICTS.find((v) => v === s)
// The held rate with its interval: a small sample shows as wide as it is.
const report = (name: string, m: FactoryMetrics) =>
  [
    `${name}, last ${m.days} days`,
    `  closed     ${m.closed.kept} kept, ${m.closed.escaped} escaped, ${m.closed.closed} PR closed, ${m.closed.dropped} dropped`,
    `  held       ${m.held ? `${share(m.held)} [${Math.round(m.held.lo * 100)}–${Math.round(m.held.hi * 100)}% at 95%]` : 'none yet'}`,
    `  $/kept     ${m.usdPerKept === null ? '-' : `$${m.usdPerKept.toFixed(2)}`}`,
    `  first pass ${share(m.fpy)}`,
    `  on a limit ${share(m.limited)}`,
    `  human      ${m.humanMin} min`,
    `  in window  ${m.inWindow}`,
    ...(m.watchUsd ? [`  watch      $${m.watchUsd.toFixed(3)}`] : []),
    ...(m.kinds ?? []).map(
      (k) =>
        `  ${k.kind.padEnd(10)} ${k.accepted} accepted, ${k.rejected} rejected, ${k.escaped} escaped, ${k.usdPerAccepted === null ? '-' : `$${k.usdPerAccepted.toFixed(2)}`}/accepted`,
    ),
  ].join('\n')

// The router's view of a project: by kind, each builder model's share with its interval and $, the best marked.
export const routeReport = (name: string, r: FactoryRoute) =>
  [
    `${name}, last ${r.days} days, best at n >= ${r.minN}`,
    ...r.kinds.flatMap((k) => [
      `  ${k.kind}${k.best ? '' : ' (no best yet)'}`,
      ...k.models.map(
        (m) =>
          `    ${k.best?.agent === m.agent && k.best.model === m.model ? '*' : ' '} ${m.agent} ${m.model ?? 'default'}\t${share(m)} [${Math.round(m.lo * 100)}–${Math.round(m.hi * 100)}%]\t${m.usdPerOk === null ? '-' : `$${m.usdPerOk.toFixed(2)}`}/ok`,
      ),
    ]),
  ].join('\n')

const HIDE = new RegExp(HIDDEN, 'gu')
// A file that the human does not trust names what it likes: none of it reaches their terminal but as text on its line.
const clean = (s: string) => termText(s).replace(HIDE, ' ')
const goals = (os: FactoryLineView['steps'][number]['outcomes']) => os.map((o) => `${o.id}:${nameOf(o.to)}`).join(' ')
const MARK = { yes: '+', no: '-', unknown: '?' }
const whyNot = (w: Walk | undefined) =>
  !w || w.is === 'yes'
    ? ''
    : [w.is === 'no' ? 'passed over' : 'not known yet', [w.by, ...(w.keys ?? [])].filter(Boolean).join(' ')].join(': ')
// A project's line, and the way of one ticket on it: + the steps it walks, - those it does not, ? not known yet. Each cell
// cleaned.
export const lineReport = (name: string, v: FactoryLineView) => {
  const i = v.item,
    mark = (h: Holds | undefined) => (i ? `${h ? MARK[h.is] : ' '} ` : ''),
    ways = new Map(i?.steps.map((s) => [s.id, s]))
  // an item keeps the line it started with: a step that is not of this one any more
  const gone = i?.steps.filter((s) => !v.steps.some((x) => x.id === s.id)) ?? []
  // an item that started has the rules of its start
  const rules = (i?.rules.map((h) => h.rule) ?? v.rules.map(({ from: _, ...x }) => x)).map((x, n) => {
    const { from, ...now } = v.rules[n] ?? { from: '' },
      text = JSON.stringify(x)
    return [`  ${mark(i?.rules[n])}rule ${n + 1}`, text === JSON.stringify(now) ? from : 'as its run started', text]
  })
  const lines: string[][] = [
    [`${name}${v.on ? '' : ': no factory settings ([factory] in its settings)'}`],
    ...v.steps.map((s) => [
      `  ${mark(ways.get(s.id))}${nameOf(s.id)}`,
      s.type,
      s.from,
      goals(s.outcomes),
      ...(s.title ? [s.title] : []),
      ...(s.off ? ['off'] : []),
      ...(s.minutes === undefined ? [] : [`${s.minutes} min`]),
      ...(s.when ? [`when ${JSON.stringify(s.when)}`] : []),
      ...(whyNot(ways.get(s.id)) ? [whyNot(ways.get(s.id))] : []),
    ]),
    ...gone.map((s) => [
      `  ${mark(s)}${nameOf(s.id)}`,
      'not in the settings any more',
      ...(whyNot(s) ? [whyNot(s)] : []),
    ]),
    ...rules,
    ...v.hooks.map((x) => ['  hook', x.from, x.on.join(', '), x.run.join(', ')]),
    ...(i
      ? [
          [
            i.key,
            i.at ?? 'not on the line',
            i.kind,
            `from ${i.source}`,
            `${i.class} (${i.classBy})`,
            `${i.limits.reviewers} reviewers`,
            `$${i.limits.maxUsd}`,
            `${i.limits.maxTurns} turns`,
            ...(i.rank ? ['first in the queue'] : []),
            ...(i.go ? [`rule ${i.go} ${i.waits ? `does not let it go now: ${whyText(i.waits)}` : 'lets it go'}`] : []),
          ],
        ]
      : []),
  ]
  return lines.map((xs) => xs.map(clean).join('\t')).join('\n')
}
// What is wrong with its settings, for stderr, each on its line. bad: a part of [factory] that is ignored is an error too.
export const lineNotes = (v: FactoryLineView) => ({
  bad: v.errors.length > 0 || !!v.ignored,
  notes: [
    ...(v.file ? [`its settings file is ${v.file}: the line does not read it until you trust it`] : []),
    ...(v.warning ? [v.warning] : []),
    ...v.errors.map((e) => `error: ${e}`),
  ].map(clean),
})

// A lesson line: its number, state, counts, source and text.
const lessonLine = (l: FactoryLesson) =>
  [`L${l.id}`, l.state, `+${l.helped} -${l.harmed}`, `${l.source.key}#${l.source.run}`, l.text].join('\t')

export async function main(argv: string[]) {
  let host = 'local'
  if (argv[0] === '--host') [, host = fail(), ...argv] = argv
  else if (argv[0] === 'line' && argv[1] === '--host') host = argv.splice(1, 2)[1] ?? fail()
  let acceptor: 'human' | undefined, agent: AgentKind | undefined, model: string | undefined
  while (argv[0] === 'enqueue' && ['--acceptor', '--agent', '--model'].includes(argv[1]!)) {
    const [, flag, v = fail()] = argv.splice(0, 3, 'enqueue')
    if (flag === '--acceptor') acceptor = v === 'human' ? v : fail()
    else if (flag === '--agent') agent = AGENTS.includes(v as AgentKind) ? (v as AgentKind) : fail()
    else model = v
  }
  const answers = ['resolve', 'gate', 'accept', 'dispute', 'answer'].includes(argv[0]!)
  const wait = answers && argv[1] === '--wait' ? argv.splice(1, 2)[1] : undefined
  if (argv[0] === 'accept' && !wait) fail()
  const [cmd, project, ...rest] = argv
  const c = (await import('./conn.ts')).createClient([host])
  const until = Date.now() + 15_000
  while (Date.now() < until && !c.hosts()[0]?.connected) await Bun.sleep(100)
  if (!c.hosts()[0]?.connected) fail(`host ${host} is not connected`)
  const call = <M extends Method>(m: M, p: Params<M>) => c.call(host, m, p).catch((e: Error) => fail(clean(e.message)))
  const projects = await call('project.list', {})
  const pid = (name?: string) =>
    !name
      ? fail()
      : (projects.find((p) => p.id === name || p.name === name) ?? fail(`no project ${name} on ${host}`)).id
  const row = (i: FactoryItem) => {
    const dispute = waitOf(i, 'dispute'),
      q = waitOf(i, 'question'),
      merge = waitOf(i, 'merge')
    return [
      i.run > 1 ? `${i.key}#${i.run}` : i.key,
      placeOf(i),
      i.kind,
      `${i.turns} turns`,
      `$${i.costUsd.toFixed(2)}`,
      ...(i.verdict ? [`verdict ${i.verdict.criteria.filter((x) => x.pass).length}/${i.verdict.criteria.length}`] : []),
      [
        dispute && `disputes ${dispute.criterion}${dispute.by === 'product' ? ' (with the product)' : ''}`,
        q && `asks ${q.who ?? 'human'}${q.product ? ' (with the product)' : ''}`,
        waitOf(i, 'report') && `seen? ${i.acceptedBy}`,
        i.why && whyText(i.why),
        ...i.waits
          .filter((w) => w.by === 'human')
          .map(
            (w) =>
              `waits for you: ${w.kind} ${w.id}${w.kind === 'step' ? ` (${w.question ? `${w.question} ` : ''}${w.outcomes.join('|')})` : ''}`,
          ),
        merge?.sign && merge.by !== 'human' && `you may accept: merge ${merge.id}`,
      ]
        .filter(Boolean)
        .join(' · '),
    ].join('\t')
  }
  // The human's act on the item of that key: on the wait they name, else on the one it shows now.
  const act = async (key: string, of: FactoryAct | ((i: FactoryItem) => FactoryAct)) => {
    const id = pid(project),
      { items } = await call('factory.list', { project: id }),
      i = items.find((x) => x.key === key.toUpperCase()) ?? fail(`no factory item ${key} in ${project}`),
      a = typeof of === 'function' ? of(i) : of,
      on = wait ?? waitIdOf(i, a.do)
    console.log(
      row(await call('factory.act', { project: id, key: i.key, ...(on !== undefined && { wait: on }), act: a })),
    )
  }
  const noted = rest.length > 2 ? { note: rest.slice(2).join(' ') } : {}

  if (cmd === 'list') {
    const r = await call('factory.list', project ? { project: pid(project) } : {})
    for (const p of projects) {
      if (project && p.id !== pid(project)) continue
      const { halted, signoff, releases } = r.projects[p.id] ?? {}
      if (!halted && !signoff && !r.items.some((i) => i.project === p.id)) continue
      console.log(`${p.name}${halted ? ' (halted)' : ''}`)
      if (signoff) console.log(`  release ${releases?.next ?? ''}\twaits for you: release-signoff ${signoff}`)
      for (const i of r.items.filter((i) => i.project === p.id)) console.log(`  ${row(i)}`)
    }
  } else if (cmd === 'line' && rest.length < 2) {
    const v = await call('factory.line', { project: pid(project), ...(rest[0] && { key: rest[0] }) })
    console.log(lineReport(projects.find((p) => p.id === pid(project))!.name, v))
    const { bad, notes } = lineNotes(v)
    for (const x of notes) console.error(x)
    process.exit(bad ? 1 : 0) // for a project's CI
  } else if (cmd === 'enqueue' && rest.length === 1) {
    const r = await call('factory.enqueue', {
      project: pid(project),
      key: rest[0]!,
      ...(acceptor && { acceptor }),
      ...(agent && { agent }),
      ...(model && { model }),
    })
    for (const i of r.items) console.log(row(i))
    for (const x of r.skipped) console.error(`skipped ${x.key}: ${x.reason}`) // an epic's child refused
  } else if (cmd === 'halt' && (rest[0] === 'on' || rest[0] === 'off'))
    await call('factory.halt', { project: pid(project), on: rest[0] === 'on' })
  else if (cmd === 'escape' && rest.length >= 2) await act(rest[0]!, { do: 'escape', reason: rest.slice(1).join(' ') })
  else if (cmd === 'settle' && rest.length === 1) await act(rest[0]!, { do: 'settle' })
  else if (cmd === 'release-signoff' && rest.length === 1)
    await call('factory.release_signoff', { project: pid(project), sha: rest[0]! })
  else if (cmd === 'gate' && rest.length >= 2 && gateVerdict(rest[1]!)) {
    const verdict = gateVerdict(rest[1]!)!
    await act(rest[0]!, { do: verdict, ...noted })
  } else if (cmd === 'accept' && rest.length >= 2 && rest[1] === 'seen') await act(rest[0]!, { do: 'seen', ...noted })
  else if (cmd === 'accept' && rest.length === 2 && (rest[1] === 'defect' || rest[1] === 'not-defect'))
    await act(rest[0]!, { do: rest[1] === 'defect' ? 'defect' : 'notDefect' })
  else if (cmd === 'accept' && rest.length >= 2) {
    const outcome = rest[1]!
    // an accept of one with its PR open signs its sha
    await act(rest[0]!, (i) =>
      hasPr(placeOf(i)) && !waitOf(i, 'step') && outcome === 'accept'
        ? { do: 'sign', ...noted }
        : { do: 'choose', outcome, ...noted },
    )
  } else if (cmd === 'dispute' && rest.length >= 2 && (rest[1] === 'keep' || rest[1] === 'drop'))
    await act(rest[0]!, { do: rest[1] === 'keep' ? 'keep' : 'dropCriterion', ...noted })
  else if (cmd === 'answer' && rest.length >= 2) await act(rest[0]!, { do: 'answer', text: rest.slice(1).join(' ') })
  else if (cmd === 'report') {
    const args = [project, ...rest].filter((x) => x !== undefined),
      at = args.indexOf('--days')
    const days = at < 0 ? undefined : Number(args.splice(at, 2)[1])
    if (args.length > 1 || (days !== undefined && !(days > 0))) fail()
    for (const m of await call('factory.metrics', { ...(args[0] && { project: pid(args[0]) }), ...(days && { days }) }))
      console.log(report(projects.find((p) => p.id === m.project)?.name ?? m.project, m))
  } else if (cmd === 'route' && !rest.length) {
    for (const r of await call('factory.route', project ? { project: pid(project) } : {}))
      console.log(routeReport(projects.find((p) => p.id === r.project)?.name ?? r.project, r))
  } else if (cmd === 'decisions') {
    const q =
      project && projects.some((p) => p.id === project || p.name === project)
        ? { project: pid(project), words: rest }
        : { project: undefined, words: [project, ...rest].filter((x) => x !== undefined) }
    for (const d of await call('factory.decisions', {
      ...(q.project && { project: q.project }),
      ...(q.words.length && { query: q.words.join(' ') }),
    }))
      console.log(decisionLine(d))
  } else if (
    cmd === 'confirm'
    && rest.length === 2
    && /^\d+$/.test(rest[0]!)
    && (rest[1] === 'yes' || rest[1] === 'no')
  )
    console.log(
      decisionLine(
        await call('factory.confirm', { project: pid(project), decision: Number(rest[0]), ok: rest[1] === 'yes' }),
      ),
    )
  else if (cmd === 'resume' && !rest.length) await call('factory.resume', { project: pid(project) })
  else if (cmd === 'watch-eval' && !rest.length) {
    const e = await call('factory.watch_eval', { project: pid(project) })
    console.log(`${e.model}\t${e.agree}/${e.n} agree`)
  } else if (cmd === 'decide-eval' && !rest.length)
    for (const e of await call('factory.decide_eval', { project: pid(project) }))
      console.log(`${e.question}\t${e.model}\t${e.agree}/${e.n} agree`)
  else if (cmd === 'lessons' && !rest.length)
    for (const l of await call('factory.lessons', { project: pid(project) })) console.log(lessonLine(l))
  else if (
    cmd === 'lesson'
    && rest.length >= 2
    && /^\d+$/.test(rest[0]!)
    && (rest[1] === 'approve' || rest[1] === 'reject' || rest[1] === 'retire')
  ) {
    console.log(
      lessonLine(
        await call('factory.lesson', {
          project: pid(project),
          id: Number(rest[0]),
          verdict: rest[1],
          ...(rest.length > 2 && { text: rest.slice(2).join(' ') }),
        }),
      ),
    )
  } else if (cmd === 'resolve' && rest.length === 2 && RESOLVE[rest[1]!])
    await act(rest[0]!, { do: RESOLVE[rest[1]!]! })
  else fail()
  process.exit(0)
}

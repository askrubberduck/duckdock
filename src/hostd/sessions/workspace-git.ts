import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { errorHead } from '../../lib/redact.ts'
import { checkBranch, git, gitLimits, gitOp, hasRef, netEnv, tryGit } from '../../node/git.ts'
import { runFile } from '../../node/proc.ts'
import { HostError, type Params, type Workspace, type WorkspaceId, type WorkspaceStatus } from '../../protocol.ts'
import type { Ctx, Deps } from './sessions.ts'

type Port = {
  serial: <T>(id: string, f: () => Promise<T>, block?: boolean) => Promise<T>
  mustWs: (id: WorkspaceId) => Workspace
  dirOf: (w: Workspace) => string
  busyWhy: (ws: WorkspaceId) => string | null
  checkedOut: (dir: string) => Promise<string | null>
  wsStatus: (id: WorkspaceId) => Promise<WorkspaceStatus>
}

// workspace.git: fetch, push, pull and the stack rebase, one op at a time per workspace.
export function createWorkspaceGit(cx: Deps, mods: () => Ctx, w: Port) {
  const { settings, redact } = cx
  const { serial, mustWs, dirOf, busyWhy, checkedOut, wsStatus } = w

  // git over the network in dir with this host's credentials, never prompting or opening an editor; its error redacted.
  async function netGit(dir: string, args: string[]) {
    const h = settings.hostEnv()
    const r = await runFile(['git', ...args], {
      cwd: dir,
      env: { ...netEnv(h.env), GIT_EDITOR: 'true' },
      timeoutMs: gitLimits.callMs,
    })
    if (r.code === 0) return
    const why = errorHead(r.stderr, (x) => redact(x, h.secrets))
    const cmd = args.find((a) => !a.startsWith('-') && !a.includes('='))
    throw new Error(`git ${cmd}: ${why || (r.code === null ? 'no answer within 60 s' : `exit ${r.code}`)}`)
  }

  const readText = (f: string) => {
    try {
      return readFileSync(f, 'utf8')
    } catch {
      return '' // gone (a deleted side): no markers
    }
  }
  // A file of the rebase under way in dir: git drops them all when the rebase ends. OWN_REBASE marks one that
  // stackRebase started.
  const OWN_REBASE = 'duckdock-stack'
  const rebaseFile = async (dir: string, f: string) =>
    (await tryGit(dir, ['rev-parse', '--path-format=absolute', '--git-path', `rebase-merge/${f}`])) ?? ''

  return {
    // workspace.git, see protocol.ts.
    workspaceGit(p: Params<'workspace.git'>) {
      const changes = p.op !== 'fetch' && p.op !== 'push'
      return serial(
        p.id,
        async () => {
          const w = mustWs(p.id)
          if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
          const dir = dirOf(w)
          if (changes) {
            const why = busyWhy(w.id)
            if (why && !p.force) throw new HostError('busy', why)
          }
          if (p.check && p.op !== 'stackRebase') throw new Error('check is for stackRebase only')
          const op = await gitOp(dir),
            o = settings.remote(w.projectId)
          const upstream = () => tryGit(dir, ['rev-parse', '-q', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'])
          const upSha = (b = '') => tryGit(dir, ['rev-parse', '-q', '--verify', `${b}@{upstream}`])
          // A rebased layer goes up over its old self. The lease names the upstream commit read after the last fetch:
          // a push that someone made since is refused, whatever a later fetch did to the tracking ref.
          const pushLayer = async (lease: string | null) => {
            if (await gitOp(dir)) return // a conflict stopped the rebase: Continue pushes
            const up = await tryGit(dir, ['rev-parse', '-q', '--symbolic-full-name', '@{upstream}'])
            if (!up || !lease) return netGit(dir, ['push', '-u', o, 'HEAD'])
            const name = up.startsWith(`refs/remotes/${o}/`) ? up.slice(`refs/remotes/${o}/`.length) : null
            // a layer that tracks another branch (the one below) never force-pushes over it
            if (name !== (await checkedOut(dir)))
              throw new Error(`the branch tracks ${up}, not its own; push it by hand`)
            await netGit(dir, ['push', `--force-with-lease=refs/heads/${name}:${lease}`, o, `HEAD:refs/heads/${name}`])
          }
          // the rebase stopped: a conflict keeps it for the human; anything else goes back
          const stopped = async (e: unknown) => {
            if (!(await gitOp(dir))) throw e
            if (await tryGit(dir, ['diff', '--name-only', '--diff-filter=U']).then((u) => !!u)) return
            await tryGit(dir, ['rebase', '--abort'])
            throw e
          }
          if (p.op === 'abort') {
            if (!op) throw new Error('no merge or rebase under way')
            await git(dir, [op, '--abort'])
          } else if (p.op === 'fetch') await netGit(dir, ['fetch', '--prune', o])
          else if (p.op === 'push') await netGit(dir, (await upstream()) ? ['push'] : ['push', '-u', o, 'HEAD'])
          else if (p.op === 'stackContinue') {
            if (op !== 'rebase') throw new Error('no rebase under way')
            const list = async (args: string[]) => ((await tryGit(dir, args)) ?? '').split('\0').filter(Boolean)
            const files = await list(['diff', '--name-only', '-z', '--diff-filter=U']),
              staged = await list(['diff', '--cached', '--name-only', '-z', 'HEAD'])
            const all = [...new Set([...files, ...staged])] // a staged file may have changed again since
            // A marker line that neither side of the commit being replayed holds as text is a conflict left over; a
            // quoted marker of either side passes.
            const markers = (text: string) => text.split('\n').filter((l) => /^(<{7}|>{7})( |$)/.test(l))
            let marked: string | undefined
            for (const f of all) {
              const own = markers(readText(join(dir, f)))
              if (!own.length) continue
              const sides = await Promise.all(['HEAD', 'REBASE_HEAD'].map((r) => tryGit(dir, ['show', `${r}:${f}`])))
              const quoted = new Set(sides.flatMap((t) => markers(t ?? '')))
              if (own.some((l) => !quoted.has(l))) {
                marked = f
                break
              }
            }
            if (marked) throw new Error(`${marked} still has conflict markers; resolve them first`)
            // A rebase that stackRebase did not start (an agent's, a pull's) is only continued: its push is the human's.
            const own = existsSync(await rebaseFile(dir, OWN_REBASE))
            let lease: string | null = null
            if (own) {
              await netGit(dir, ['fetch', '--prune', o])
              // the branch before the rebase must hold what is on origin now, or the push would drop a newer push;
              // HEAD is detached mid rebase, so the branch comes from the rebase's own state
              const head = readText(await rebaseFile(dir, 'head-name')).trim(),
                from = readText(await rebaseFile(dir, 'orig-head')).trim()
              lease = head ? await upSha(head.replace(/^refs\/heads\//, '')) : null // <b>@{upstream} wants a short name
              if (lease && (!from || (await tryGit(dir, ['merge-base', '--is-ancestor', lease, from])) === null))
                throw new Error(`the branch on ${o} moved during the rebase; abort and rebase again`)
            }
            if (all.length) await git(dir, ['add', '-A', '--', ...all])
            await netGit(dir, ['rebase', '--continue']).catch(stopped)
            if (own) await pushLayer(lease)
          } else if (p.op === 'stackRebase') {
            if (op) throw new Error(`a ${op} is under way in ${w.dir}; finish or abort it first`)
            if (!(await checkedOut(dir)))
              throw new Error(`workspace ${w.name} has a detached HEAD; check out a branch first`)
            if (!p.onto) throw new Error('stackRebase needs onto: the branch below')
            if (await tryGit(dir, ['status', '--porcelain', '--untracked-files=no']).then((s) => !!s))
              throw new Error(`workspace ${w.name} has uncommitted changes; commit them first`)
            const below = await checkBranch(w.repoPath, p.from ?? p.onto)
            const onto = `refs/remotes/${o}/${await checkBranch(w.repoPath, p.onto)}`
            // Where this layer's own commits start, read before the fetch prunes a merged layer's branch: the tip of
            // the layer below that it left, from its reflog (fork-point) when that layer was rewritten since, else
            // the common commit. A fork-point that would drop a commit the rewritten layer no longer holds falls
            // back to the common commit: a replay may conflict, a drop loses work.
            // ponytail: a below already pruned here leaves the trunk's common commit, so a squash-merged layer's
            // commits replay too and may conflict; the conflict shows, as any.
            const left = async (r: string) => {
              if (!(await hasRef(dir, r))) return null
              const plain = await tryGit(dir, ['merge-base', r, 'HEAD'])
              const fork = await tryGit(dir, ['merge-base', '--fork-point', r, 'HEAD'])
              if (!fork || !plain || fork === plain) return plain
              const lost = await tryGit(dir, ['cherry', r, fork, plain])
              return lost?.split('\n').some((l) => l.startsWith('+')) ? plain : fork
            }
            const start =
              (await left(`refs/remotes/${o}/${below}`)) ?? (await left(`refs/heads/${below}`)) ?? (await left(onto))
            await netGit(dir, ['fetch', '--prune', o])
            if (!(await hasRef(dir, onto))) throw new Error(`no branch ${p.onto} on ${o}`)
            if (!start) throw new Error(`this branch shares no commit with ${p.onto}`)
            if (await tryGit(dir, ['rev-list', '--merges', `${start}..HEAD`]).then((m) => !!m))
              throw new Error('this layer has merge commits; rebase it by hand')
            const lease = await upSha()
            // Origin at a state this branch once had (a push failed after an earlier rebase) lacks nothing: a pull
            // there would bring back the lower layer's old commits.
            const had = (
              (await tryGit(dir, ['log', '-g', '-n', '100', '--format=%H', `refs/heads/${await checkedOut(dir)}`]))
              ?? ''
            ).split('\n')
            const held = lease && (await tryGit(dir, ['rev-list', '--count', lease, '--not', ...had.filter(Boolean)]))
            const lacks =
              held !== '0'
              && lease
              && (await tryGit(dir, ['rev-list', '--count', '--right-only', '--cherry-pick', 'HEAD...@{upstream}']))
            if (lacks && lacks !== '0')
              throw new Error(`the branch on ${o} has ${lacks} commit(s) this workspace lacks; pull first`)
            // a layer that tracks another branch (the one below) refuses here, before its rebase, as pushLayer would after
            const up = await tryGit(dir, ['rev-parse', '-q', '--symbolic-full-name', '@{upstream}'])
            if (up && up !== `refs/remotes/${o}/${await checkedOut(dir)}`)
              throw new Error(`the branch tracks ${up}, not its own; push it by hand`)
            if (p.check) return wsStatus(w.id) // a stack sync's question: each refusal above, nothing moved
            await netGit(dir, [
              '-c',
              'rebase.autoStash=false',
              '-c',
              'rebase.updateRefs=false',
              'rebase',
              '--onto',
              onto,
              start,
            ]).catch(stopped)
            if (await gitOp(dir)) writeFileSync(await rebaseFile(dir, OWN_REBASE), '') // stopped on a conflict: Continue pushes
            await pushLayer(lease)
          } else {
            if (op) throw new Error(`a ${op} is under way in ${w.dir}; finish or abort it first`)
            if (!(await checkedOut(dir)))
              throw new Error(`workspace ${w.name} has a detached HEAD; check out a branch first`)
            // A host without pull.rebase refuses a diverged branch: a merge then (it keeps a pushed branch pushable);
            // a host that sets pull.rebase keeps its way
            const how = (await tryGit(dir, ['config', '--get', 'pull.rebase'])) ? [] : ['--no-rebase']
            await netGit(dir, ['pull', ...how, '--no-edit']).catch(async (e) => {
              if (!(await gitOp(dir))) throw e // a conflict stops it mid merge/rebase: the status shows it
            })
          }
          if (changes || p.op === 'fetch') mods().queueDiff(w.id)
          return wsStatus(w.id)
        },
        changes,
      )
    },
  }
}

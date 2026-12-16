import { type SyntaxStyle, pathToFiletype } from '@opentui/core'
import { type ReactNode } from 'react'

import { waitsAgent } from '../../client/artifacts.ts'
import { changeTree, fileNote, liveTurn } from '../../client/changes.ts'
import { PROGRAM_ROLE, programWord, scriptState } from '../../client/look.ts'
import { ago, setupText } from '../../client/store.ts'
import { t, tn } from '../../i18n/index.ts'
import { type Artifact, type ArtifactThread, type FileContent, isMd } from '../../protocol.ts'
import { type Changes } from '../hooks/use-changes.ts'
import { type Keys } from '../hooks/use-keys.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { type Prompts } from '../hooks/use-prompts.ts'
import { type Scripts } from '../hooks/use-scripts.ts'
import { type ProjectTrust } from '../hooks/use-trust.ts'
import { windowStart, cut } from '../keys.ts'
import { type Place } from '../nav.ts'
import { WsInfo, FileLine } from '../panel.tsx'
import { Trust } from '../popup.tsx'
import { Md } from '../transcript-text.tsx'
import { C, Click, type Row, textRow } from '../views.tsx'

type WsViewModel = Pick<Nav, 'mainRef' | 'wsCur'>
  & Pick<Changes, 'gitBusy' | 'st' | 'stErr' | 'statusKey'>
  & Pick<ProjectTrust, 'trustV'> & {
    at: Place
    port: string
    arts?: Artifact[]
    art: FileContent | null // an artifact opened from o (use-art-view.ts): in place of the info, esc back
    threads: ArtifactThread[] // its comment threads, under it
    syntax: SyntaxStyle
  }
// The main view on a workspaces row (its info or its project's trust page), on the changes and on the scripts.
export function wsView(m: WsViewModel) {
  const { art, arts, at, gitBusy, mainRef, port, st, stErr, statusKey, syntax, threads, trustV, wsCur } = m
  const w = at.w
  let title: string, body: ReactNode
  if (w && art)
    return {
      title: `${art.path} · ${w.name}${art.truncated ? ` · ${t('tui.artCut')}` : ''}`,
      body: (
        <scrollbox
          ref={mainRef}
          key={`${wsCur}/${art.path}`}
          flexGrow={1}
        >
          {isMd(art.path) ? (
            <Md
              text={art.text ?? ''}
              syntax={syntax}
            />
          ) : art.text === null ? (
            <text fg={C.dim}>{t('tui.artBinary')}</text>
          ) : (
            // code as the changes' diff shows it (file-view.html 5): highlighted by its name, its line numbers
            <line-number fg={C.dim}>
              <code
                content={art.text}
                filetype={art.truncated ? undefined : pathToFiletype(art.path)} // a cut 1 MB file: plain, keys stay quick
                syntaxStyle={syntax}
                conceal={false}
                fg={C.text}
              />
            </line-number>
          )}
          {threads.length > 0 && (
            <text
              fg={C.dim}
              marginTop={1}
            >
              {`── ${t('tui.artThreads')} · ${tn('thread.count', threads.filter((x) => x.state === 'open').length)} ──`}
            </text>
          )}
          {threads.map((th) => (
            <box
              key={th.id}
              flexDirection="column"
              marginTop={1}
            >
              <text fg={th.state === 'open' ? C.text : C.dim}>
                <span fg={C.accentText}>▤</span> {th.quote ? `«${th.quote.split('\n')[0]}»` : t('thread.wholeFile')}
                <span fg={C.dim}>
                  {` · ${t(th.state !== 'open' ? 'thread.resolved' : waitsAgent(th) ? 'thread.waits' : 'thread.open')}`}
                </span>
              </text>
              {th.notes.map((n, i) => (
                <text
                  key={i}
                  fg={C.text}
                >
                  {'  '}
                  <b>{t(n.by === 'human' ? 'thread.you' : 'thread.agent')}</b>
                  <span fg={C.dim}>{` ${ago(Date.now() - n.at)}  `}</span>
                  {n.text}
                </text>
              ))}
            </box>
          ))}
        </scrollbox>
      ),
      tabbed: false,
    }
  title = w ? `${w.name} · ${at.h.name} · ${w.branch ?? w.dir}${port}` : t('tui.trust', { name: at.p.name })
  body = w ? (
    <scrollbox
      ref={mainRef}
      key={wsCur}
      flexGrow={1}
    >
      <WsInfo
        h={at.h}
        w={w}
        st={st}
        err={stErr}
        busy={gitBusy?.for === statusKey ? gitBusy.op : undefined}
        arts={arts}
      />
    </scrollbox>
  ) : (
    <Trust
      p={at.p}
      v={trustV}
    />
  )
  return { title, body, tabbed: false }
}

type ChangesViewModel = Pick<
  Changes,
  | 'asTree'
  | 'commits'
  | 'diffKey'
  | 'diffPick'
  | 'fileIdx'
  | 'files'
  | 'fold'
  | 'order'
  | 'setFilePath'
  | 'st'
  | 'stErr'
  | 'toggleFold'
  | 'vs'
>
  & Pick<Prompts, 'lift'>
  & Pick<Nav, 'cur' | 'focus' | 'focusOn' | 'mainRef'> & {
    at: Place
    lines: number
    mainW: number
    syntax: SyntaxStyle
  }
export function changesView(m: ChangesViewModel) {
  const {
    asTree,
    at,
    commits,
    cur,
    diffKey,
    diffPick,
    fileIdx,
    files,
    focus,
    focusOn,
    fold,
    lift,
    lines,
    mainRef,
    mainW,
    order,
    setFilePath,
    st,
    stErr,
    syntax,
    toggleFold,
    vs,
  } = m
  const w = at.w
  let title: string,
    body: ReactNode,
    tabbed = false
  const sum = (k: 'added' | 'removed') => files?.reduce((n, f) => n + f[k], 0) ?? 0
  const changesNote =
    (files?.length ? `${tn('count.files', files.length)} +${sum('added')} −${sum('removed')} · ` : '')
    + (diffPick === '' || diffPick.startsWith('b:')
      ? t('tui.diffBranch') + vs
      : diffPick === 'u'
        ? t('tui.diffUncommitted')
        : diffPick.startsWith('p:')
          ? t('tui.diffPr', { n: diffPick.slice(2) })
          : diffPick.startsWith('t:')
            ? t(liveTurn(cur?.session) === Number(diffPick.slice(2)) ? 'tui.diffTurnRunning' : 'tui.diffTurn', {
                n: diffPick.slice(2),
              })
            : t('tui.diffCommit', {
                sha: diffPick.slice(2, 9),
                subject: commits.find((c) => `c:${c.sha}` === diffPick)?.subject ?? '',
              }))
    + (st?.ahead == null ? '' : ` · ↑${st.ahead}${st.behind ? ` ↓${st.behind}` : ''}`)
    + (st?.dirty ? ` · ${t('tui.dirty', { n: st.dirty })}` : '')
    + (st && stErr ? ` · ${t('panel.stale')}` : '')
  // The file list on the left, every file's diff under its header on the right (as Claude's changes view).
  title = changesNote
  tabbed = true
  const inner = mainW - 4,
    lw = Math.min(44, Math.max(20, Math.floor(inner / 3))),
    rows = Math.max(1, lines - lift - 4)
  const list: ({ i: number; depth: number } | { dir: string; name: string; depth: number })[] = !files
    ? []
    : asTree
      ? changeTree(files).map((r) =>
          r.kind === 'dir' ? { dir: r.path, name: r.name, depth: r.depth } : { i: r.i, depth: r.depth },
        )
      : order.map((i) => ({ i, depth: 0 }))
  const selRow = list.findIndex((r) => 'i' in r && r.i === fileIdx),
    from = windowStart(Math.max(0, selRow), list.length, rows)
  const onList = focus === 'changes'
  body = !files ? (
    <text fg={C.dim}>{w ? '…' : t('diff.noChanges')}</text>
  ) : !files.length ? (
    <text fg={C.dim}>{t('diff.noChanges')}</text>
  ) : (
    <box
      flexDirection="row"
      flexGrow={1}
    >
      <box
        flexDirection="column"
        width={lw}
        flexShrink={0}
        border={['right']}
        borderColor={C.dim}
        paddingRight={1}
      >
        {list.slice(from, from + rows).map((r) =>
          'dir' in r ? (
            <text
              key={`d${r.dir}`}
              height={1}
              flexShrink={0}
              wrapMode="none"
              fg={C.dim}
            >
              {cut(`${'  '.repeat(r.depth)}${r.name}/`, lw - 2)}
            </text>
          ) : (
            <Click
              key={r.i}
              click={() => (focusOn('changes'), setFilePath(files[r.i]!.path))}
              backgroundColor={r.i === fileIdx ? (onList ? C.selBg : undefined) : undefined}
            >
              <FileLine
                f={files[r.i]!}
                width={lw - 2}
                indent={'  '.repeat(r.depth)}
                dir={!asTree}
                sel={r.i === fileIdx}
              />
            </Click>
          ),
        )}
      </box>
      <scrollbox
        ref={mainRef}
        key={diffKey}
        flexGrow={1}
        paddingLeft={1}
      >
        {order.map((i) => {
          const f = files[i]!,
            open = !fold.has(f.path)
          return (
            <box
              key={f.path}
              id={`cf-${f.path}`}
              flexDirection="column"
              flexShrink={0}
            >
              <Click
                click={() => (focusOn('changes'), setFilePath(f.path), toggleFold(f.path))}
                backgroundColor={i === fileIdx ? C.selBg : undefined}
              >
                <text
                  fg={C.dim}
                  flexShrink={0}
                  wrapMode="none"
                >
                  {open ? '▾ ' : '▸ '}
                </text>
                <FileLine
                  f={f}
                  width={inner - lw - 3}
                  dir
                  sel={i === fileIdx}
                />
              </Click>
              {open
                && (f.hunks ? (
                  <diff
                    diff={f.patch}
                    view="unified"
                    showLineNumbers
                    filetype={pathToFiletype(f.path)}
                    syntaxStyle={syntax}
                    fg={C.text}
                    lineNumberFg={C.dim}
                    addedSignColor={C.ok}
                    removedSignColor={C.dim}
                    addedBg={C.diffAdd}
                    removedBg={C.diffDel}
                  />
                ) : (
                  <text
                    fg={C.dim}
                    wrapMode="none"
                  >
                    {'  '}
                    {fileNote(f)}
                  </text>
                ))}
              <text
                height={1}
                flexShrink={0}
              >
                {' '}
              </text>
            </box>
          )
        })}
      </scrollbox>
    </box>
  )
  return { title, body, tabbed }
}

type ScriptsViewModel = Pick<Scripts, 'list' | 'logs' | 'scriptIdx' | 'scriptName' | 'scriptsErr' | 'scriptsKey'>
  & Pick<Prompts, 'lift'>
  & Pick<Nav, 'focus' | 'mainRef'>
  & Pick<Keys, 'pickScript'> & { at: Place; lines: number; mainW: number; port: string }
export function scriptsView(m: ScriptsViewModel) {
  const {
    at,
    focus,
    lift,
    lines,
    list,
    logs,
    mainRef,
    mainW,
    pickScript,
    port,
    scriptIdx,
    scriptName,
    scriptsErr,
    scriptsKey,
  } = m
  const w = at.w
  let title: string,
    body: ReactNode,
    tabbed = false
  const scriptRows: Row[] = !w
    ? []
    : [
        textRow('0', t('dock.setup'), setupText(w.setup)),
        ...(list === null
          ? [
              {
                node: () => (
                  <text
                    key="…"
                    fg={C.dim}
                  >
                    …
                  </text>
                ),
              },
            ]
          : []),
        ...(scriptsErr
          ? [
              {
                node: () => (
                  <text
                    key="err"
                    fg={C.err}
                  >
                    {scriptsErr}
                  </text>
                ),
              },
            ]
          : list && !list.length
            ? [
                {
                  node: () => (
                    <text
                      key="none"
                      fg={C.dim}
                    >
                      {t('tui.noRun')}
                    </text>
                  ),
                },
              ]
            : []),
        ...(list ?? []).map((s, i) => {
          const said = w?.scriptStatus?.[s.name],
            word = programWord(said)
          return textRow(
            String(i + 1),
            `${s.title ?? s.name}${s.default ? ` (${t('common.default')})` : ''}  ${s.command}`,
            <>
              {scriptState(s)}
              {said && word && <span fg={C[PROGRAM_ROLE[said.state]]}>{` · ${word}`}</span>}
            </>,
            s.running ? C.ok : C.text,
          )
        }),
      ]
  // The changes' totals: N files +A -D · what against (branch and base, or the turn) · ↑ahead ↓behind · dirty.
  // The scripts' list (a third of the rows at most), then the picked one's log.
  const log = scriptName && logs[scriptName]
  title = `${t('tui.scripts', { name: w?.name ?? at.p.name })}${port}${scriptName ? ` · ${(scriptIdx && list?.[scriptIdx - 1]?.title) || scriptName}` : ''}`
  tabbed = true
  const sel = String(scriptIdx),
    max = Math.max(1, Math.floor((lines - lift - 4) / 3))
  const from = windowStart(
    Math.max(
      0,
      scriptRows.findIndex((r) => r.id === sel),
    ),
    scriptRows.length,
    max,
  )
  body = (
    <>
      {scriptRows.slice(from, from + max).map((r) =>
        r.id === undefined ? (
          r.node(false, focus === 'scripts')
        ) : (
          <Click
            key={r.id}
            flexDirection="column"
            click={() => pickScript(r.id!)}
          >
            {r.node(r.id === sel, focus === 'scripts')}
          </Click>
        ),
      )}
      <text
        height={1}
        flexShrink={0}
        wrapMode="none"
        fg={C.dim}
      >
        {'─'.repeat(Math.max(0, mainW - 4))}
      </text>
      <scrollbox
        ref={mainRef}
        key={`${scriptsKey}-${scriptIdx}`}
        stickyScroll
        stickyStart="bottom"
        flexGrow={1}
      >
        <text fg={log ? C.text : C.dim}>{log || t('panel.noOutput')}</text>
      </scrollbox>
    </>
  )
  return { title, body, tabbed }
}

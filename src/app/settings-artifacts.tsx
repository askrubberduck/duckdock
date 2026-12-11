/** @jsxImportSource react */
// Settings › Artifacts: the lab's switch and every project's values (dock.json); and the projects that set their own,
// which the Feed page lists too.
import { readHost } from '../client/scope.ts'
import { originOf, type Group } from '../client/sidebar.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { ARTIFACT_COPY, ARTIFACT_DIR, COMMENT_WAKE, type DockSettings, type ProjectSettings } from '../protocol.ts'
import { lab } from './models.tsx'
import { LabRow } from './settings-app.tsx'
import { AutoField, Err, Loading, Mark, Row, Sec, useLoad, useSave } from './settings-kit.tsx'
import { List, ListRow } from './ui/list.tsx'
import { Seg } from './ui/menu.tsx'

type Own = Pick<ProjectSettings, 'feed' | 'artifactCopy' | 'artifactDir' | 'commentWake'>
type Copy = Group['on'][number]

const onOff = (v: boolean) => t(v ? 'tui.on' : 'tui.off')
const wakeWord = (v: 'always' | 'idle') => t(v === 'idle' ? 'settings.project.wakeIdle' : 'settings.project.wakeAlways')
// A project's own values in words, the page's keys alone; none: ''.
const WORDS = {
  feed: (o: Own) => o.feed !== undefined && onOff(o.feed),
  artifacts: (o: Own) =>
    [
      o.artifactCopy !== undefined && `${t('settings.project.artifactCopy')}: ${onOff(o.artifactCopy)}`,
      o.artifactDir !== undefined && `${t('settings.project.artifactDir')}: ${o.artifactDir}`,
      o.commentWake !== undefined && `${t('settings.project.commentWake')}: ${wakeWord(o.commentWake)}`,
    ]
      .filter(Boolean)
      .join(' · '),
}
const KEYS = ['feed', 'artifactCopy', 'artifactDir', 'commentWake'] as const
const OWN_LAYERS: readonly (string | undefined)[] = ['repo', 'file', 'local']

// The projects whose own layers (the repository's, the project file, this copy's) set the page's values. A copy off
// line has only its repository's, from dock.json; its host is named as not read, as one whose read failed.
export function ProjectOverrides({
  of,
  client,
  groups,
  dock,
  ready,
  repoName,
  copyName,
  open,
}: {
  of: keyof typeof WORDS
  client: Client
  groups: Group[]
  dock?: DockSettings // none on a paired device, or while it does not parse
  ready: boolean // dock.json's read is in
  repoName: (g: Group) => string
  copyName: (g: Group, o: Copy) => string
  open: (g: Group, o: Copy) => void
}) {
  const own = async ({ h, p }: Copy, g: Group): Promise<{ v: Own; unread?: string }> => {
    const origin = originOf(g)
    const repo: Own = (origin !== null && dock?.repos?.[origin]) || {}
    if (!h.connected) return { v: repo, unread: h.name }
    const v = await readHost(client.call, h.name, 'settings', { project: p.id }).catch(() => null)
    return v
      ? { v: Object.fromEntries(KEYS.filter((k) => OWN_LAYERS.includes(v.from?.[k])).map((k) => [k, v.effective[k]])) }
      : { v: repo, unread: h.name }
  }
  const at = groups.map((g) => [
    g.key,
    g.on.map((o) => [o.h.name, o.p.id, o.h.connected, o.p.trustColor, o.p.trustMode]),
  ])
  const [got] = useLoad(
    () =>
      Promise.all(
        groups.map(async (g) => {
          const on = await Promise.all(
            g.on.map(async (o) => {
              const { v, unread } = await own(o, g)
              return { g, o, unread, text: WORDS[of](v) || '' }
            }),
          )
          // one row while every copy reads the same, else one a copy that has its own
          const rows = on.every((x) => x.text === on[0]!.text)
            ? on.slice(0, 1).map((x) => ({ ...x, name: repoName(g) }))
            : on.map((x) => ({ ...x, name: `${g.name} · ${copyName(g, x.o)}` }))
          return { rows: rows.filter((x) => x.text), unread: on.flatMap((x) => x.unread ?? []) }
        }),
      ).then((r) => ({
        rows: r.flatMap((x) => x.rows),
        unread: [...new Set(r.flatMap((x) => x.unread))].join(', '),
      })),
    [of, ready, JSON.stringify(at), JSON.stringify(dock?.repos)],
    [],
  )
  const rows = ready ? got?.rows : undefined
  return (
    <Sec
      id="overrides"
      title={t('settings.overrides')}
      note={t(`settings.overrides.${of}`)}
    >
      <Loading on={!rows} />
      {rows?.length === 0 && !got?.unread && <p className="muted">{t('settings.overrides.none')}</p>}
      {!!rows?.length && (
        <List
          label={t('settings.overrides')}
          cols="minmax(120px, 1fr) minmax(160px, 2.5fr)"
          act="150px"
          head={[t('settings.overrides.project'), t('settings.overrides.own')]}
        >
          {rows.map(({ g, o, name, text }) => (
            <ListRow
              key={`${o.h.name}/${o.p.id}`}
              id={`${o.h.name}/${o.p.id}`}
              name={name}
              cells={[name, text]}
              action={
                <button
                  className="btn sm"
                  onClick={() => open(g, o)}
                >
                  {t('settings.overrides.open')}
                </button>
              }
            />
          ))}
        </List>
      )}
      {rows && got?.unread && <p className="muted">{t('settings.overrides.unread', { hosts: got.unread })}</p>}
    </Sec>
  )
}

// save: dock.json's (none on a paired device, which has no such file); dock: the file, absent while it loads; bad: it
// does not parse.
export function ArtifactsPage({
  dock,
  save,
  bad,
  children,
}: {
  dock?: DockSettings
  save?: (patch: unknown) => Promise<unknown>
  bad: boolean
  children: React.ReactNode
}) {
  const copyS = useSave(),
    dirS = useSave(),
    wakeS = useSave()
  return (
    <>
      <LabRow lab="artifacts" />
      {lab('artifacts') && (
        <>
          {save && dock && (
            <Sec
              id="common"
              title={t('settings.artifacts.common')}
              note={t('settings.artifacts.commonNote')}
            >
              <fieldset
                className="host-page"
                disabled={bad}
              >
                <Row
                  id="artifactCopy"
                  title={t('settings.project.artifactCopy')}
                  desc={t('settings.project.artifactCopyHint')}
                  mark={<Mark s={copyS} />}
                >
                  <Seg
                    name="artifactCopy"
                    label={t('settings.project.artifactCopy')}
                    value={(dock.artifactCopy ?? ARTIFACT_COPY) ? 'on' : 'off'}
                    onChange={(v) =>
                      copyS.go(() => save({ artifactCopy: (v === 'on') === ARTIFACT_COPY ? null : v === 'on' }))
                    }
                    options={[
                      { value: 'on', label: t('tui.on') },
                      { value: 'off', label: t('tui.off') },
                    ]}
                  />
                </Row>
                <Err e={copyS.err} />
                <Sec
                  id="artifactDir"
                  title={t('settings.project.artifactDir')}
                  head={<Mark s={dirS} />}
                  className="row"
                >
                  <AutoField
                    label=""
                    aria-label={t('settings.project.artifactDir')}
                    className="mono"
                    name="artifactDir"
                    value={dock.artifactDir ?? ''}
                    placeholder={ARTIFACT_DIR}
                    hint={t('settings.project.artifactDirHint')}
                    save={(v) => dirS.go(() => save({ artifactDir: v || null }))}
                  />
                </Sec>
                <Err e={dirS.err} />
                <Row
                  id="commentWake"
                  title={t('settings.project.commentWake')}
                  desc={t('settings.project.commentWakeHint')}
                  mark={<Mark s={wakeS} />}
                >
                  <Seg
                    name="commentWake"
                    label={t('settings.project.commentWake')}
                    value={dock.commentWake ?? COMMENT_WAKE}
                    onChange={(v) => wakeS.go(() => save({ commentWake: v === COMMENT_WAKE ? null : v }))}
                    options={(['always', 'idle'] as const).map((v) => ({ value: v, label: wakeWord(v) }))}
                  />
                </Row>
                <Err e={wakeS.err} />
              </fieldset>
            </Sec>
          )}
          {children}
        </>
      )}
    </>
  )
}

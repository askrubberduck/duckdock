/** @jsxImportSource react */
// The kits page's dialogs. Import: a .ddkit read first (kit.put dry), with what it would replace and what in it looks
// like a key, then put (from import), or under another name. Edit and New kit: the kit editor (kit-editor.tsx), saved
// by src/client/kit-edit.ts (a new kit: captured on the reading host, put from pack, then edited).
import { useEffect, useState } from 'react'

import { download, uploaded } from '../client/attach.ts'
import {
  captureHosts,
  dec,
  draftOf,
  type KitDraft,
  newDraft,
  ownInstall,
  saveDraft,
  saveNew,
  setupCmds,
} from '../client/kit-edit.ts'
import { kitSlug } from '../client/kit-look.ts'
import { AGENT_NAME } from '../client/look.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { KitShow, LibraryKit, Result } from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { KitEditor, KitSide, usePreview } from './kit-editor.tsx'
import { Err, useSave } from './settings-kit.tsx'
import { Dialog, IconButton } from './ui/ui.tsx'

const short = (v: string) => v.slice(0, 4)
type Call = Pick<WsClient, 'call'>

export function KitImport({
  client,
  src,
  file,
  close,
  done,
}: {
  client: Call
  src: string
  file: { name: string; data: string }
  close: () => void
  done: (name: string) => void
}) {
  const [token, setToken] = useState<string>()
  const [peek, setPeek] = useState<Result<'kit.put'>>()
  const [as, setAs] = useState<string | null>(null) // another name, while asked
  const s = useSave()
  useEffect(
    () =>
      void s.go(async () => {
        const up = await uploaded((...x) => client.call(...x), src, { files: [{ name: file.name, data: file.data }] })
        const tk = up.files![0]!.token
        setToken(tk)
        setPeek(await client.call(src, 'kit.put', { token: tk, from: 'import', dry: true }))
      }),
    [],
  )
  const go = (name?: string) =>
    s.go(async () => {
      const k = await client.call(src, 'kit.put', { token: token!, from: 'import', ...(name && { as: name }) })
      done(k.name)
      close()
    })
  const k = peek
  return (
    <Dialog
      className="kit-import"
      onClose={close}
    >
      <h3>{t('kits.importTitle', { file: file.name })}</h3>
      <Err e={s.err} />
      {k && (
        <>
          <div className="kit-parts">
            {!!k.parts.skills && <span className="badge">{t('kits.skills', { n: k.parts.skills })}</span>}
            {!!k.parts.agents && <span className="badge">{t('kits.agents', { n: k.parts.agents })}</span>}
            {!!k.parts.commands && <span className="badge">{t('kits.commands', { n: k.parts.commands })}</span>}
            {!!k.parts.instructions && (
              <span className="badge">{t('kits.instructions', { n: k.parts.instructions })}</span>
            )}
          </div>
          <p className="dim small">
            {t('kits.importMeta', {
              name: k.name,
              v: short(k.version),
              agents: k.agents.map((a) => AGENT_NAME[a]).join(', '),
            })}
          </p>
          {!!k.exec && <p className="dim small">{t('kits.execHint')}</p>}
          {k.replaces && (
            <div className="banner">
              {t('kits.replaces', {
                name: k.name,
                v: k.replaces.version ? short(k.replaces.version) : '—',
                hosts:
                  k.replaces.hosts === null
                    ? t('kits.hostsNone')
                    : k.replaces.hosts === 'all'
                      ? t('kits.all')
                      : k.replaces.hosts.join(', '),
              })}
            </div>
          )}
          {k.warnings?.map((w) => (
            <div
              key={w}
              className="banner warn"
            >
              {t('kits.keyWarn', { at: w })}
            </div>
          ))}
          <p className="dim small">{t('kits.importHint')}</p>
        </>
      )}
      {as !== null && (
        <input
          className="mono"
          value={as}
          placeholder={t('kits.otherName')}
          aria-label={t('kits.otherName')}
          onChange={(e) => setAs(e.target.value)}
        />
      )}
      <div className="actions">
        <button
          type="button"
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        {k?.replaces && (
          <button
            type="button"
            className="ghost"
            disabled={as !== null && !as.trim()}
            onClick={() => (as === null ? setAs(`${k.name}-2`) : void go(as.trim()))}
          >
            {as === null ? t('kits.importAs') : t('kits.importAsGo', { name: as.trim() || '…' })}
          </button>
        )}
        <span className="grow" />
        <button
          type="button"
          className="primary"
          disabled={!k}
          onClick={() => void go()}
        >
          {t('kits.importGo')}
        </button>
      </div>
    </Dialog>
  )
}

// Settings › Kits' Edit (kit: a library kit, kit.show first) and New kit (none): the kit editor in a dialog, its
// preview beside it. A new kit's name is its title's slug; it takes no name in the library.
export function KitEdit({
  client,
  src,
  kit,
  lib,
  close,
  done,
}: {
  client: Pick<WsClient, 'call' | 'setupKit'>
  src: string
  kit: LibraryKit | null
  lib: LibraryKit[]
  close: () => void
  done: (name: string) => void
}) {
  const hosts = captureHosts(state.hosts)
  const read = hosts.includes('local') ? 'local' : (hosts[0] ?? '')
  const [show, setShow] = useState<KitShow>()
  const [d, setD] = useState<KitDraft | null>(() => (kit ? null : newDraft(read)))
  const s = useSave()
  useEffect(() => {
    if (kit)
      void s.go(async () => {
        const sh = await client.call(src, 'kit.show', { name: kit.name })
        const install = sh.files.some((f) => f.path === 'install.sh')
          ? dec((await client.call(src, 'kit.file', { name: kit.name, path: 'install.sh' })).data)
          : null
        setShow(sh)
        setD(draftOf(kit, sh, read, install))
      })
  }, [])
  const call = client.call.bind(client)
  const slug = kit ? kit.name : kitSlug(d?.title ?? '')
  const title = d?.title.trim() ?? ''
  const preview = usePreview(
    client,
    {
      items: d?.items ?? [],
      lib: true,
      plugins: d?.plugins ?? [],
      ...(d && !ownInstall(d) && { commands: setupCmds(d) }),
      head: {
        ...(title && title !== slug && { title }),
        ...(d?.desc.trim() && { description: d.desc.trim() }),
        agents: d?.agents ?? [],
      },
    },
    slug || 'kit',
    !!d,
  )
  const save = () =>
    s.go(async () => {
      if (!kit && lib.some((k) => k.name === slug)) throw new Error(t('kits.newTaken', { name: slug }))
      const k = kit ? await saveDraft(call, src, kit, show!, d!) : await saveNew(call, src, slug, d!)
      done(k?.name ?? slug)
      close()
    })
  const head = d && (
    <div className="hf">
      <label htmlFor="ke-n">{t('kits.newName')}</label>
      <input
        id="ke-n"
        value={d.title}
        placeholder={kit?.name ?? 'vk-base'}
        aria-label={t('kits.newName')}
        onChange={(e) => {
          const v = e.target.value
          setD((x) => x && { ...x, title: v })
        }}
      />
      <small className="dim mono">
        {kit
          ? t('kits.editFile', { file: `${kit.name}.ddkit` })
          : slug
            ? t('kits.newFile', { file: `${slug}.ddkit` })
            : t('kits.newNoFile')}
      </small>
    </div>
  )
  return (
    <Dialog
      className="add-host prep kit-ed"
      aria-labelledby="ke-t"
      onClose={close}
    >
      <div className="dlg-head">
        <h3 id="ke-t">
          {kit ? t('kits.editTitle', { name: kit.title ?? kit.name }) : t('kits.newTitle')}
          <span className="grow" />
          <IconButton
            icon="x"
            label={`${t('settings.close')} (esc)`}
            onClick={close}
          />
        </h3>
        <div className="dlg-row">
          <span className="dlg-src">{kit ? t('kits.editFile', { file: `${kit.name}.ddkit` }) : t('ke.newSrc')}</span>
        </div>
      </div>
      <div className="prep-grid ke-grid">
        <div className="prep-main">
          {d && (
            <KitEditor
              client={client}
              src={src}
              d={d}
              set={(f) => setD((x) => x && f(x))}
              head={head}
              name={slug}
              kit={kit ?? undefined}
              show={show}
              others={lib.filter((k) => k.name !== kit?.name)}
              hosts={hosts}
            />
          )}
          <Err e={s.err} />
        </div>
        <aside className="prep-side">
          <KitSide
            preview={preview}
            plugins={d?.plugins ?? []}
          >
            <small className="help">{t('kits.editHint')}</small>
          </KitSide>
        </aside>
      </div>
      <div className="actions">
        <button
          type="button"
          onClick={close}
        >
          {t('common.cancel')}
        </button>
        <span className="grow" />
        <button
          type="button"
          className="primary"
          disabled={!d || !d.agents.length || !slug || s.busy}
          onClick={() => void save()}
        >
          {t(kit ? 'kits.save' : 'kits.newGo')}
        </button>
      </div>
    </Dialog>
  )
}

// A kit's .ddkit as a file download (kit.get export: refused when something in it looks like a key).
export async function exportKit(client: Call, src: string, k: LibraryKit) {
  const b = await client.call(src, 'kit.get', { name: k.name, export: true })
  const parts = await download((...x) => client.call(...x), src, b.token)
  const url = URL.createObjectURL(new Blob(parts as BlobPart[], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${k.name}.ddkit`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

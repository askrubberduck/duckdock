import { useState, useEffect } from 'react'

import { msg } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { type Result } from '../../protocol.ts'
import { type Pop } from '../items/pop.ts'
import { pathParts } from '../keys.ts'
import { run } from '../nav.ts'
import { type Nav } from './use-nav.ts'

type AddProjectModel = Pick<Nav, 'focusOn' | 'pop' | 'setPop' | 'setWsPick'> & { call: Client['call'] }
// Add project: the typed path's directory on the popup's host, and adding it.
export function useAddProject(m: AddProjectModel) {
  const { call, focusOn, pop, setPop, setWsPick } = m
  // Add project: fs.list of the typed path's directory on the popup's host.
  const add = pop?.k === 'menu' && pop.kind === 'add' ? pop : null
  const dirsKey = add ? `${add.host}\0${pathParts(add.q).dir}` : ''
  const [dirs, setDirs] = useState<{ for: string; r?: Result<'fs.list'>; err?: string } | null>(null)
  useEffect(() => {
    if (!dirsKey) return
    const [host, dir] = dirsKey.split('\0') as [string, string]
    let live = true
    call(host, 'fs.list', { path: dir }).then(
      (r) => live && setDirs({ for: dirsKey, r }),
      (e) => live && setDirs({ for: dirsKey, err: msg(e) }),
    )
    return () => void (live = false)
  }, [dirsKey])
  // The loaded listing of the menu's directory, if any.
  const listed = (m: Extract<Pop, { k: 'menu' }>) =>
    dirs?.for === `${m.host}\0${pathParts(m.q).dir}` ? dirs.r : undefined
  function addProject(m: Extract<Pop, { k: 'menu' }>) {
    const { dir, tail } = pathParts(m.q)
    const host = m.host!
    const path = (tail ? m.q : dir).replace(/(.)\/$/, '$1')
    setPop(null)
    void run(call(host, 'project.add', { path }).then((p) => (setWsPick(`p:${host}/${p.id}`), focusOn('ws'))))
  }

  return { dirs, listed, addProject }
}
export type AddProject = ReturnType<typeof useAddProject>

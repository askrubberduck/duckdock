import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import { buildingIn, feed } from './views.ts'

// The views a client reads again while they build (buildingIn), fed from each host's factory.list.
test("a client forgets a view a project's list no longer has: nothing left to read again", () => {
  const item = (views: object[]) => ({ project: 'p', key: 'K-1', views }) as never
  feed('h', [item([{ name: 'm', state: 'building', stage: 'gate' }])], asProjectId('p'))
  expect(buildingIn()).toEqual([{ host: 'h', project: asProjectId('p') }])
  feed('h', [item([])], asProjectId('p'))
  expect(buildingIn()).toEqual([])
})

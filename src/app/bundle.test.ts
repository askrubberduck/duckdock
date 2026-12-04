import { expect, test } from 'bun:test'

// AGENTS.md: the app imports types only, so zod stays out of dist/app. One runtime import of a schema module (a
// constant beside its schema) brings all of zod in, and nothing else fails: PKG_NAME in kit-schema.ts did, 2026-11-22.
test('the app bundle has no zod', async () => {
  const r = await Bun.build({ entrypoints: [`${import.meta.dir}/main.tsx`], target: 'browser', metafile: true })
  expect(r.success).toBe(true)
  const inputs = Object.keys(r.metafile!.inputs)
  expect(inputs.filter((k) => k.includes('node_modules/zod/'))).toEqual([])
})

import { expect, test } from 'bun:test'

import { feedbackUrl } from './feedback.ts'

test("a bug's link fills fields that the form has, and names no host", async () => {
  const hosts = [
    { name: 'local', platform: 'darwin-arm64' },
    { name: 'secret-box', platform: 'linux-x64' },
  ] as never
  const url = feedbackUrl('bug', { client: 'TUI', hosts, host: 'secret-box' })
  const { template, ...fields } = Object.fromEntries(new URL(url).searchParams)
  const form = Bun.YAML.parse(await Bun.file(`.github/ISSUE_TEMPLATE/${template}`).text()) as {
    body: { id?: string; attributes: { options?: string[] } }[]
  }
  for (const id of Object.keys(fields)) expect(form.body.map((f) => f.id)).toContain(id)
  expect(form.body.find((f) => f.id === 'client')!.attributes.options).toContain(fields.client!)
  expect(fields.systems).toBe('darwin-arm64; host: linux-x64')
  expect(url).not.toContain('secret-box')
})

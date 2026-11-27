import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AdapterEvent, AdapterImage, AdapterStart } from '../protocol.ts'
import { antigravity } from './antigravity.ts'

// The adapter against the real `agy acp` and its model (a few cents, agy's login): opt in with AGY_REAL=1 where agy is
// on PATH.
const real = process.env.AGY_REAL === '1' && !!Bun.which('agy')

async function chat(cwd: string, secret: string, resume?: string) {
  const log: AdapterEvent[] = []
  let ended = Promise.withResolvers<void>()
  const mcp: AdapterStart['mcp'] = {
    command: process.execPath,
    args: [join(import.meta.dir, 'fixtures/echo-mcp.ts')],
    env: { SECRET: secret },
  }
  const a = await antigravity({
    cwd,
    permission: 'ask',
    model: 'gemini-3.8-flash-low',
    instructions: 'End every answer with the word QUACK.',
    mcp,
    ...(resume && { resume }),
    emit(e) {
      log.push(e)
      if (e.type === 'approval_request') a.approve(e.id, 'allow')
      if (e.type === 'turn_complete') ended.resolve()
    },
    beforeTool: async () => {},
  })
  const turn = async (text: string, images?: AdapterImage[]) => {
    ended = Promise.withResolvers<void>()
    log.length = 0
    await a.send(text, images)
    await ended.promise
    return [...log]
  }
  return { a, turn }
}
const said = (t: AdapterEvent[]) => t.flatMap((e) => (e.type === 'assistant_text' ? [e.text] : [])).join('\n')

test.skipIf(!real)(
  "real agy acp: duckdock's MCP server and the project prompt reach the model; a resume takes the new server env",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dd-agyreal-'))
    try {
      const one = await chat(dir, 'pelican-42')
      const t1 = await one.turn(
        'Remember the word walrus. Then call the secret_word tool of the duckdock MCP server (why: test) and tell me the word it returns.',
      )
      expect(t1.find((e) => e.type === 'tool_call')).toMatchObject({ name: 'mcp__duckdock__secret_word', kind: 'mcp' })
      expect(t1.find((e) => e.type === 'approval_request')).toMatchObject({ tool: 'mcp__duckdock__secret_word' })
      expect(said(t1)).toContain('pelican-42')
      expect(said(t1)).toContain('QUACK')
      expect(t1.at(-1)).toMatchObject({ type: 'turn_complete', model: 'gemini-3.8-flash-low' })
      const id = one.a.agentSessionId!
      await one.a.stop()

      const two = await chat(dir, 'otter-7', id)
      expect(two.a.agentSessionId).toBe(id)
      const t2 = await two.turn(
        'Which word did I ask you to remember? Then call the duckdock secret_word tool again (why: x) and say its word.',
      )
      expect(said(t2)).toContain('walrus')
      expect(said(t2)).toContain('otter-7')
      await two.a.stop()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
  240_000,
)

// Solid red 1x1 PNG.
const RED_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='

test.skipIf(!real)(
  'real agy acp: images reach the model',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dd-agyimg-'))
    try {
      const one = await chat(dir, 'unused')
      const img: AdapterImage = { mime: 'image/png', data: RED_PNG, path: join(dir, 'red.png') }
      const t = await one.turn('What single color is this solid image? Reply with the color name.', [img])
      expect(t.some((e) => e.type === 'error')).toBe(false)
      expect(said(t).toLowerCase()).toContain('red')
      await one.a.stop()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
  120_000,
)

test.skipIf(!real)(
  'real agy acp: plan mode emits a proposal without blocking artifacts, and exitPlan executes edits in default mode',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dd-agyplan-'))
    const file = join(dir, 'note.txt')
    writeFileSync(file, 'before\n')
    try {
      const log: AdapterEvent[] = []
      let ended = Promise.withResolvers<void>()
      const a = await antigravity({
        cwd: dir,
        permission: 'bypass',
        plan: true,
        model: 'gemini-3.8-flash-low',
        emit(e) {
          log.push(e)
          if (e.type === 'approval_request') a.approve(e.id, 'allow')
          if (e.type === 'turn_complete') ended.resolve()
        },
        beforeTool: async () => {},
      })
      const run = async (text: string, exitPlan?: true) => {
        ended = Promise.withResolvers<void>()
        log.length = 0
        await a.send(text, undefined, exitPlan)
        await ended.promise
        return [...log]
      }
      const t1 = await run(
        'Write a short plan artifact (write_file with ArtifactMetadata RequestFeedback: true, UserFacing: true) describing how to replace "before" with "after" in note.txt. Do not run shell commands and do not edit note.txt yet.',
      )
      const done1 = t1.at(-1)
      expect(done1).toMatchObject({ type: 'turn_complete', proposal: { id: expect.stringMatching(/^plan:/) } })
      const proposal = done1?.type === 'turn_complete' ? done1.proposal : undefined
      expect(proposal?.text.trim().length).toBeGreaterThan(0)
      expect(readFileSync(file, 'utf8')).toBe('before\n')

      const t2 = await run(`Implement this plan:\n\n${proposal!.text}`, true)
      expect(t2.some((e) => e.type === 'approval_request')).toBe(false)
      expect(readFileSync(file, 'utf8')).toContain('after')
      await a.stop()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
  180_000,
)

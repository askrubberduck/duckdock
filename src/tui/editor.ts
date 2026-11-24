import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// text in $VISUAL (else $EDITOR, else vi) on this machine, in a file of its own (0600: a draft may hold a secret),
// removed after. The text it saved, less the newline an editor ends a file with; a failed editor: its exit code.
export async function editText(text: string, run: (argv: string[]) => Promise<number>) {
  const dir = mkdtempSync(join(tmpdir(), 'duckdock-draft-')),
    path = join(dir, 'draft.md')
  try {
    writeFileSync(path, text, { mode: 0o600 })
    const code = await run(['sh', '-c', 'exec ${VISUAL:-${EDITOR:-vi}} "$1"', 'sh', path])
    return code === 0 ? readFileSync(path, 'utf8').replace(/\n$/, '') : { code }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

import { join } from 'node:path'

import { hostd, readAskFile } from './mcp-rpc.ts'

// `duckdock open --ask <file> <url>...`: a chat's BROWSER (hostd/sessions-agent.ts browserCmd; file: hostd's, 0600,
// with the chat's token and duckdock's home). Each link goes on the chat as a card (url.ask) for the human to open;
// nothing opens here. As BROWSER it exits 0 even when hostd refuses a link: a caller that tries the next browser on a
// failure (Python's webbrowser) would open it with no click. The link goes on stderr either way. Out of a duckdock
// chat it fails, so the command's own fallback (print the link) shows it.
export async function open(argv: string[]) {
  const file = argv[0] === '--ask' ? argv[1] : undefined,
    urls = argv.slice(file ? 2 : 0)
  if (!urls.length) {
    process.stderr.write('usage: duckdock open <url>\n')
    process.exit(2)
  }
  if (!file) {
    process.stderr.write(`duckdock open: not in a duckdock chat. Open it yourself: ${urls.join(' ')}\n`)
    process.exit(1)
  }
  for (const url of urls)
    try {
      const { token, home } = readAskFile(file)
      await hostd(join(home, 'hostd.sock'))('url.ask', { token, url, by: 'cli' })
      process.stderr.write(`duckdock: the link is in the chat for the human to open: ${url}\n`)
    } catch (e) {
      process.stderr.write(`duckdock open: ${e instanceof Error ? e.message : String(e)}. Open it yourself: ${url}\n`)
    }
  process.exit(0)
}

// `duckdock pool explain "<command>"`: where the pool would run a command from this folder now, and why.
import { setLang, t } from '../../i18n/index.ts'
import { termText } from '../board/board.ts'
import { tuiLang } from '../prefs.ts'
import { msg } from '../types.ts'
import { poolSize, poolWhy } from './box.ts'

export async function main(argv: string[]) {
  setLang(tuiLang())
  const [act, ...rest] = argv,
    command = rest.join(' ').trim()
  if (act !== 'explain' || !command) (console.error(t('pool.cli.usage')), process.exit(2))
  const c = (await import('../hosts/conn.ts')).createClient(['local'])
  const until = Date.now() + 15_000
  while (Date.now() < until && !c.hosts()[0]?.connected) await Bun.sleep(50)
  const host = c.hosts()[0]
  if (!host?.connected) {
    // error: for one, hostd refuses an agent's process
    console.error(host?.error ? t('pool.cli.failed', { why: termText(host.error) }) : t('pool.cli.down'))
    process.exit(1)
  }
  try {
    const { cmd, heavy, need, hosts } = await c.call('local', 'pool.explain', { cwd: process.cwd(), command })
    const lines = !heavy
      ? [t('pool.cli.home', { cmd })]
      : [
          need?.memory
            ? t('pool.cli.need', { cmd, size: poolSize({ cores: Math.ceil(need.cores), memory: need.memory }) })
            : t('pool.cli.unknown', { cmd }),
          ...hosts.map((h) => `  ${h.chosen ? '✓' : ' '} ${h.host || t('box.m.this')}: ${poolWhy(h.why)}`),
          ...(hosts.some((h) => h.chosen) ? [] : [t('pool.cli.waits')]),
        ]
    for (const l of lines) console.log(termText(l))
    process.exit(0)
  } catch (e) {
    console.error(msg(e))
    process.exit(1)
  }
}

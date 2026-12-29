/** @jsxImportSource react */
// The log of the screen's page (screen/screen.tsx) at its foot: errors, failed requests and what the page wrote. One button
// makes a thread of an error, for the chat's agent.
import { useEffect, useRef, useState } from 'react'

import { t } from '../../i18n/index.ts'
import { type ArtifactThread, PAGE_DATA, type ScreenLog } from '../../protocol.ts'
import { IconButton } from '../ui/ui.tsx'

const LABEL_MAX = 60,
  QUOTE_MAX = 2000 // artifact.comment's quote
// A long line was cut (hostd hostd/screens/agent.ts LOG_MAX): it loses its last word, as half a secret would pass redaction.
const LONG = 1400
const whole = (s: string) => (s.length < LONG ? s : s.replace(/\S*$/, '…'))

// The line as a thread's quote, as an element's is (hostd hostd/screens/pins.ts): a label, then the page's words under the mark.
function logQuote({ kind, text }: ScreenLog) {
  const first = text.split('\n')[0]!
  const label = first.length > LABEL_MAX ? `${first.slice(0, first.lastIndexOf(' ', LABEL_MAX) + 1).trim()}…` : first
  for (let s = whole(text); ; s = s.slice(0, Math.floor(s.length * 0.8)).replace(/\S*$/, '…')) {
    const quote = `${label}\n${PAGE_DATA} ${JSON.stringify({ [kind === 'failed' ? 'request' : 'console']: s })}`
    if (quote.length <= QUOTE_MAX) return quote
  }
}

export function ScreenConsole({
  logs,
  threads,
  send,
  open,
  close,
}: {
  logs: ScreenLog[]
  threads: ArtifactThread[] // the page's: a line that has an open one leads to it
  send?: (quote: string) => Promise<string | undefined> // to the chat, the new thread's id; none: no chat
  open: (thread: string) => void
  close: () => void
}) {
  const list = useRef<HTMLDivElement>(null),
    foot = useRef(true) // it stands at the end, and follows
  // The host takes secrets out of a quote: the thread of one sent from here is known by its id.
  const [sent, setSent] = useState<Record<string, string>>({}) // by quote; '': on its way
  const go = async (quote: string) => {
    setSent((s) => ({ ...s, [quote]: '' }))
    const id = await send!(quote)
    setSent(({ [quote]: _, ...s }) => (id ? { ...s, [quote]: id } : s))
  }
  const here = logs.findLastIndex((l) => l.kind === 'page') // the lines before it are other pages'
  useEffect(() => {
    if (foot.current) list.current?.scrollTo(0, list.current.scrollHeight)
  }, [logs])
  return (
    <section
      className="screen-console"
      aria-label={t('screen.console')}
    >
      <div className="panel-head">
        <b className="xs grow">{t('screen.console')}</b>
        <IconButton
          icon="x"
          label={t('settings.close')}
          onClick={close}
        />
      </div>
      <div
        ref={list}
        className="screen-logs"
        onScroll={(e) => {
          const el = e.currentTarget
          foot.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8
        }}
      >
        {!logs.length && <div className="muted xs">{t('screen.consoleNone')}</div>}
        {logs.map((l, i) => {
          const bad = i > here && (l.kind === 'error' || l.kind === 'failed'),
            quote = bad ? logQuote(l) : '',
            had =
              bad && threads.find((x) => !x.pin && x.state === 'open' && (x.quote === quote || x.id === sent[quote]))
          return (
            <div
              key={i}
              className="screen-log"
              data-kind={l.kind}
            >
              <span className="mono grow">{l.text}</span>
              {had ? (
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() => open(had.id)}
                >
                  {t('board.thread')}
                </button>
              ) : (
                bad
                && send && (
                  <button
                    type="button"
                    className="btn sm"
                    disabled={sent[quote] === ''}
                    onClick={() => void go(quote)}
                  >
                    {t('screen.toChat')}
                  </button>
                )
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

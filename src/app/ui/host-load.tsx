/** @jsxImportSource react */
// Shared host load block (1-to-1 in Resources, Factory › Hosts and Settings › System):
// fixed-column header (■ DD | Overall) + CPU, MEM and optional GPU rows with composite ticks, sparkline and HOT.
import { LOAD_HISTORY } from '../../client/host-domain.ts'
import { loadCells, loadHistory } from '../../client/system.ts'
import { t } from '../../i18n/index.ts'
import type { HostLoad as HostLoadData } from '../../protocol.ts'
import { heatStyle } from './gauge.tsx'

const W = 54,
  H = 15

function pts(xs: number[]) {
  const step = W / (LOAD_HISTORY - 1)
  return xs.map(
    (x, i) => `${(W - (xs.length - 1 - i) * step).toFixed(1)},${(H - 1 - Math.min(1, x) * (H - 2)).toFixed(1)}`,
  )
}

function LoadSpark({ all, own }: { all: number[]; own: number[] | null }) {
  const ap = all.length > 1 ? pts(all) : null
  const op = own && own.length > 1 ? pts(own) : null
  const firstX = ap ? ap[0]!.split(',')[0] : '0'
  return (
    <svg
      className="spk"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <line
        x1="0"
        y1="1"
        x2={W}
        y2="1"
      />
      {ap && (
        <>
          <polygon
            className="all-area"
            points={`${ap.join(' ')} ${W},${H} ${firstX},${H}`}
          />
          <polyline
            className="all-line"
            points={ap.join(' ')}
          />
        </>
      )}
      {op && (
        <polyline
          className="own-line"
          points={op.join(' ')}
        />
      )}
    </svg>
  )
}

export function HostLoad({ hist }: { hist: readonly HostLoadData[] }) {
  const rows = loadHistory(hist)
  if (!rows.length) return null
  return (
    <div className="load-list">
      <div className="lhead">
        <span />
        <span
          className="c-own"
          title="duckdock"
        >
          <i
            className="own-dot"
            aria-hidden="true"
          />
          DD
        </span>
        <span className="c-all">{t('procs.overall')}</span>
        <span />
        <span />
        <span />
      </div>
      {rows.map((r) => (
        <div
          key={r.key}
          className={`lrow${r.level !== 'ok' ? ` ${r.level}` : ''}`}
        >
          <span className="lk">{r.key.toUpperCase()}</span>
          <span className={`c-own${r.ownText === null ? ' none' : ''}`}>{r.ownText ?? '—'}</span>
          <span className="c-all">{r.allText}</span>
          <div
            className="segs"
            role="meter"
            aria-label={r.key.toUpperCase()}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(r.allShare * 100)}
          >
            {loadCells(r.ownShare, r.allShare, 20).map(({ c, heat }, i) => (
              <i
                key={i}
                className={c === 'off' ? undefined : c === 'half' ? 'on half' : c === 'all' ? 'on' : c}
                style={c === 'own' ? undefined : heatStyle(heat)}
              />
            ))}
          </div>
          <LoadSpark
            all={r.allSeries}
            own={r.ownSeries}
          />
          <span className="lhot">{r.level === 'err' && <span className="an-hot">HOT</span>}</span>
          <div
            className="lspec-row trunc"
            title={r.spec}
          >
            {r.spec}
          </div>
        </div>
      ))}
    </div>
  )
}

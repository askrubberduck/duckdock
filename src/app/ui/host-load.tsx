/** @jsxImportSource react */
// Shared host load block (1-to-1 in Resources, Factory › Hosts and Settings › System):
// fixed-column header (■ DD | Overall) + CPU, MEM and optional GPU rows with composite ticks, sparkline and HOT, then a
// row a disk (no spark) and the disk I/O and network rates (no meter).
import { DISK_AT, diskRows, flowRows, loadCells, loadHistory } from '../../client/system.ts'
import { t } from '../../i18n/index.ts'
import { LOAD_HISTORY, type HostLoad as HostLoadData } from '../../protocol.ts'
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

function Meter({ label, all, cells }: { label: string; all: number; cells: ReturnType<typeof loadCells> }) {
  return (
    <div
      className="segs"
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(all * 100)}
    >
      {cells.map(({ c, heat }, i) => (
        <i
          key={i}
          className={c === 'off' ? undefined : c === 'half' ? 'on half' : c === 'all' ? 'on' : c}
          style={c === 'own' ? undefined : heatStyle(heat)}
        />
      ))}
    </div>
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
          <Meter
            label={r.key.toUpperCase()}
            all={r.allShare}
            cells={loadCells(r.ownShare, r.allShare, 20)}
          />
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
      {diskRows(hist.at(-1)!).map((r) => (
        <div
          key={r.mount}
          className={`lrow${r.level !== 'ok' ? ` ${r.level}` : ''}`}
        >
          <span className="lk">DISK</span>
          <span className="c-own none">—</span>
          <span className="c-all">{r.allText}</span>
          <Meter
            label={`DISK ${r.mount}`}
            all={r.allShare}
            cells={loadCells(0, r.allShare, 20, DISK_AT)}
          />
          <span />
          <span className="lhot">{r.level === 'err' && <span className="an-hot">HOT</span>}</span>
          <div
            className="lspec-row"
            title={`${r.mount} · ${r.spec}`}
          >
            <span className="trunc">{r.mount}</span>
            <span className="lfree">&nbsp;· {r.spec}</span>
          </div>
        </div>
      ))}
      {flowRows(hist).map((r) => (
        <div
          key={r.key}
          className="lrow lflow"
        >
          <span className="lk">{r.key.toUpperCase()}</span>
          <span className="lfacts">
            {r.facts.map((f) => (
              <span key={f.label}>
                {f.label} <b>{f.value}</b>
              </span>
            ))}
          </span>
          <LoadSpark
            all={r.series}
            own={null}
          />
        </div>
      ))}
    </div>
  )
}

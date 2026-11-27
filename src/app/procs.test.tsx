/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import type { HostLoad as HostLoadData } from '../protocol.ts'
import { HostLoad } from './ui/host-load.tsx'

const GB = 2 ** 30

test('HostLoad: unified ■ DD | Overall header, CPU/MEM/GPU rows, HOT stamp, composite segments and sparklines', () => {
  const s1: HostLoadData = {
    cpus: 8,
    cpuModel: 'Apple M1',
    cpuSpeed: 2400,
    cpuUsage: 0.7,
    ownCpu: 0.06,
    memTotal: 24 * GB,
    memAvailable: Math.round(6 * GB),
    ownMem: Math.round(1.15 * GB),
    gpu: { model: 'NVIDIA T4', util: 0.4, memUsed: 3 * GB, memTotal: 16 * GB },
  }
  const s2: HostLoadData = {
    ...s1,
    cpuUsage: 0.98,
    memAvailable: Math.round(5.6 * GB),
  }
  const html = renderToStaticMarkup(<HostLoad hist={[s1, s2]} />)
  expect(html).toContain('DD</span><span class="c-all">Overall</span>')
  expect(html).toContain('lrow err')
  expect(html).toContain('<span class="lk">CPU</span><span class="c-own">6%</span><span class="c-all">98%</span>')
  expect(html).toContain('<span class="an-hot">HOT</span>')
  expect(html).toContain('Apple M1 · 2.4 GHz · 8 cores')
  expect(html).toContain('lrow warn')
  expect(html).toContain('<span class="lk">MEM</span><span class="c-own">1.15G</span><span class="c-all">18.4G</span>')
  expect(html).toContain('>24G<')
  expect(html).toContain('<span class="lk">GPU</span><span class="c-own none">—</span><span class="c-all">40%</span>')
  expect(html).toContain('NVIDIA T4 · 3.0/16G')
  expect(html).toContain('<i class="own"></i>')
  expect(html).toContain('<polyline class="all-line"')
  expect(html).toContain('<polyline class="own-line"')
  expect(html).not.toContain('High')
  expect(html).not.toContain('Medium')
  expect(html).not.toContain('Low')
})

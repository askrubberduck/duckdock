// A QR code (ISO/IEC 18004) of a short text, for Settings › Remote access: byte mode, error correction L, versions 1–8, after
// Nayuki's QR Code generator (MIT). No dependency for one picture.
// ponytail: mask 0 always (any mask is valid; the penalty pick only helps marginal scanners) and version 8 at most
// (192 bytes, a direct link fits): a longer text gets no QR (undefined). Version 9 has the same rules, 10 a longer count.
const EC = [0, 7, 10, 15, 20, 26, 18, 20, 24] // error correction codewords per block, by version
const BLOCKS = [0, 1, 1, 1, 1, 1, 2, 2, 2]
const TOTAL = [0, 26, 44, 70, 100, 134, 172, 196, 242] // all codewords

// GF(2^8) mod x^8 + x^4 + x^3 + x^2 + 1.
const mul = (x: number, y: number) => {
  let z = 0
  for (let i = 7; i >= 0; i--) z = (z << 1) ^ ((z >>> 7) * 0x11d) ^ (((y >>> i) & 1) * x)
  return z
}
function ecc(data: number[], degree: number) {
  const div = new Array<number>(degree).fill(0)
  div[degree - 1] = 1
  for (let i = 0, root = 1; i < degree; i++, root = mul(root, 2))
    for (let j = 0; j < degree; j++) div[j] = mul(div[j]!, root) ^ (j + 1 < degree ? div[j + 1]! : 0)
  const out = new Array<number>(degree).fill(0)
  for (const b of data) {
    const f = b ^ out.shift()!
    out.push(0)
    div.forEach((d, i) => (out[i]! ^= mul(d, f)))
  }
  return out
}

// Rows of modules, true dark; no quiet zone.
export function qr(text: string): boolean[][] | undefined {
  const bytes = [...new TextEncoder().encode(text)]
  const ver = [1, 2, 3, 4, 5, 6, 7, 8].find((v) => TOTAL[v]! - EC[v]! * BLOCKS[v]! >= bytes.length + 2) // + mode and count
  if (!ver) return
  const cap = TOTAL[ver]! - EC[ver]! * BLOCKS[ver]!,
    ec = EC[ver]!,
    n = BLOCKS[ver]!
  const bits: number[] = []
  const put = (v: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((v >>> i) & 1)
  }
  ;(put(4, 4), put(bytes.length, 8), bytes.forEach((b) => put(b, 8)))
  ;(put(0, Math.min(4, cap * 8 - bits.length)), put(0, (8 - (bits.length % 8)) % 8))
  const data: number[] = []
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0))
  for (let p = 0xec; data.length < cap; p ^= 0xec ^ 0x11) data.push(p)
  // Equal blocks at L up to version 8, interleaved: their data, then their error correction.
  const len = cap / n,
    blocks = Array.from({ length: n }, (_, i) => data.slice(i * len, (i + 1) * len)),
    ecs = blocks.map((b) => ecc(b, ec))
  const words: number[] = []
  for (let i = 0; i < len; i++) blocks.forEach((b) => words.push(b[i]!))
  for (let i = 0; i < ec; i++) ecs.forEach((e) => words.push(e[i]!))

  const size = ver * 4 + 17
  const m = Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
    fixed = m.map((r) => r.slice())
  const set = (x: number, y: number, on: boolean) => ((m[y]![x] = on), (fixed[y]![x] = true))
  for (let i = 0; i < size; i++) (set(6, i, i % 2 === 0), set(i, 6, i % 2 === 0)) // timing
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ] as const)
    // finders and their separators
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx,
          y = cy + dy,
          d = Math.max(Math.abs(dx), Math.abs(dy))
        if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4)
      }
  // Alignment patterns: at each crossing of these but the finders' three.
  const at = ver < 2 ? [] : ver < 7 ? [6, size - 7] : [6, (size - 1) / 2, size - 7]
  for (const cy of at)
    for (const cx of at)
      if (!(cx === 6 && cy === 6) && !(cx === 6 && cy === size - 7) && !(cx === size - 7 && cy === 6))
        for (let dy = -2; dy <= 2; dy++)
          for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
  // The version, from 7 up, twice: BCH(18,6).
  if (ver > 6) {
    let rem = ver
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
    for (let i = 0; i < 18; i++) {
      const on = ((((ver << 12) | rem) >>> i) & 1) === 1,
        a = size - 11 + (i % 3),
        b = Math.floor(i / 3)
      ;(set(a, b, on), set(b, a, on))
    }
  }
  // Format: level L (01), mask 0, BCH(15,5).
  let rem = 8
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  const f = ((8 << 10) | rem) ^ 0x5412,
    bit = (i: number) => ((f >>> i) & 1) === 1
  for (let i = 0; i <= 5; i++) set(8, i, bit(i))
  ;(set(8, 7, bit(6)), set(8, 8, bit(7)), set(7, 8, bit(8)))
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i))
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i))
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i))
  set(8, size - 8, true)
  // The codewords, two columns at a time from the right, up then down; masked (x + y) % 2 == 0.
  let i = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let v = 0; v < size; v++)
      for (let j = 0; j < 2; j++) {
        const x = right - j,
          y = ((right + 1) & 2) === 0 ? size - 1 - v : v
        if (fixed[y]![x]) continue
        const on = i < words.length * 8 && ((words[i >>> 3]! >>> (7 - (i & 7))) & 1) === 1
        i++
        m[y]![x] = on !== ((x + y) % 2 === 0)
      }
  }
  return m
}

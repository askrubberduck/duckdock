// A file of an official release, checked against the sum that duckdock pins for it.
export async function download(
  url: string,
  o: { to: string; sha256: string; maxBytes: number; signal: AbortSignal },
): Promise<void> {
  const r = await fetch(url, { signal: o.signal })
  if (!r.ok || !r.body) throw new Error(`${url} answered ${r.status}`)
  const sum = new Bun.CryptoHasher('sha256'),
    out = Bun.file(o.to).writer()
  let size = 0
  try {
    for await (const b of r.body) {
      if ((size += b.length) > o.maxBytes) throw new Error(`the download is over ${o.maxBytes >> 20} MB`)
      sum.update(b)
      void out.write(b)
      await out.flush()
    }
  } finally {
    await out.end()
  }
  if (sum.digest('hex') !== o.sha256) throw new Error("the download's sha256 is not the release's")
}

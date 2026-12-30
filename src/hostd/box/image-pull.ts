// An image out of its registry without a Docker, and into one: for another host's containers (box/serve.ts). With no
// login: a private image is refused by its registry, and the error says so.
import { z } from 'zod'

import type { ImageParts } from '../../schema/params/box.ts'
import { parse } from '../../schema/settings.ts'

const LIST = 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json',
  ONE = 'application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json'
const MAX_JSON = 4 << 20

const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/, { error: 'a sha256 digest' })
const blob = z.object({ mediaType: z.string(), digest, size: z.number().int().min(0) })
const index = z.object({
  manifests: z.array(
    blob.extend({ platform: z.object({ os: z.string(), architecture: z.string() }).partial().optional() }),
  ),
})
const manifest = z.object({ mediaType: z.string().optional(), config: blob, layers: z.array(blob).max(200) })
type Part = ImageParts['config']

// node:26, ghcr.io/owner/name@sha256:… → where it lies, as docker reads a name.
function refOf(image: string) {
  const [, name = '', tag, at] = /^(.+?)(?::([\w][\w.-]*))?(?:@(sha256:[0-9a-f]{64}))?$/.exec(image) ?? []
  const [first = '', ...rest] = name.split('/')
  const own = rest.length > 0 && (/[.:]/.test(first) || first === 'localhost')
  const path = own ? rest.join('/') : rest.length ? name : `library/${name}`
  return {
    host: own && first !== 'docker.io' ? first : 'registry-1.docker.io',
    path: first === 'docker.io' && rest.length === 1 ? `library/${rest[0]}` : path,
    ref: at ?? tag ?? 'latest',
  }
}

// The registries that a host asks by itself for another one's containers. Any other address may be of its own network.
const PUBLIC = new Set([
  ...['registry-1.docker.io', 'ghcr.io', 'quay.io', 'gcr.io', 'mcr.microsoft.com', 'public.ecr.aws', 'registry.k8s.io'],
  'registry.gitlab.com',
])
export const inPublic = (image: string) => PUBLIC.has(refOf(image).host)

export async function pullImage(image: string, arch: string, signal: AbortSignal) {
  const { host, path, ref } = refOf(image)
  let token = ''
  const get = async (what: string, accept = '*/*'): Promise<Response> => {
    const ask = () =>
      fetch(`https://${host}/v2/${path}/${what}`, {
        headers: { Accept: accept, ...(token && { Authorization: `Bearer ${token}` }) },
        signal,
      })
    let r = await ask()
    if (r.status === 401) {
      // no token yet, or an old one: a large image takes longer than it lives
      const say = r.headers.get('www-authenticate') ?? '',
        field = (k: string) => new RegExp(`${k}="([^"]*)"`).exec(say)?.[1]
      const realm = field('realm')
      if (/^bearer /i.test(say) && realm?.startsWith('https://')) {
        const u = new URL(realm)
        u.searchParams.set('scope', `repository:${path}:pull`)
        if (field('service')) u.searchParams.set('service', field('service')!)
        const t = (await (await fetch(u, { signal })).json()) as { token?: unknown; access_token?: unknown }
        token = String(t.token ?? t.access_token ?? '')
        if (token) r = await ask()
      }
    }
    if (!r.ok)
      throw new Error(
        r.status === 401 || r.status === 403 || r.status === 404
          ? `the image ${image} is not public, or not there (${host} says ${r.status})`
          : `${host} answered ${r.status} for the image ${image}`,
      )
    return r
  }
  const json = async (what: string, accept?: string) => {
    const b = new Uint8Array(await (await get(what, accept)).arrayBuffer())
    if (b.length > MAX_JSON) throw new Error(`the image ${image} has a manifest too large`)
    const own = `sha256:${new Bun.CryptoHasher('sha256').update(b).digest('hex')}`
    const asked = what.split('/').at(-1)!
    if (asked.startsWith('sha256:') && asked !== own) throw new Error(`${host} sent a broken part of ${image}`)
    return { b, digest: own, v: JSON.parse(new TextDecoder().decode(b)) as object }
  }
  let m = await json(`manifests/${ref}`, `${LIST}, ${ONE}`)
  if ('manifests' in m.v) {
    const one = parse(index, m.v, 'image').manifests.find(
      (x) => x.platform?.os === 'linux' && x.platform.architecture === arch,
    )
    if (!one) throw new Error(`the image ${image} has no version for linux/${arch}`)
    m = await json(`manifests/${one.digest}`, ONE)
  }
  const { mediaType = ONE.split(',')[0]!, config, layers } = parse(manifest, m.v, 'image')
  const conf = await json(`blobs/${config.digest}`)
  const parts: ImageParts = {
    mediaType,
    manifest: { digest: m.digest, size: m.b.length },
    config: { digest: config.digest, size: conf.b.length },
    layers: layers.map(({ digest, size }) => ({ digest, size })),
  }
  return {
    parts,
    // The manifest, the config and each layer, one after another.
    async *bytes(): AsyncGenerator<Uint8Array> {
      yield m.b
      yield conf.b
      for (const l of uniq(layers)) yield* whole(l)
    },
  }

  // A layer's bytes; one that is not what the manifest says ends the load.
  async function* whole(l: Part) {
    const h = new Bun.CryptoHasher('sha256')
    let n = 0
    for await (const b of (await get(`blobs/${l.digest}`)).body!) {
      h.update(b)
      if ((n += b.length) > l.size) break
      yield b
    }
    if (n !== l.size || `sha256:${h.digest('hex')}` !== l.digest)
      throw new Error(`${host} sent a broken part of ${image}`)
  }
}
const uniq = <T extends Part>(l: T[]) => [...new Map(l.map((x) => [x.digest, x])).values()]
export const imageBytes = (p: ImageParts) => [p.manifest, p.config, ...uniq(p.layers)].reduce((n, x) => n + x.size, 0)

// The same parts as `docker load` reads them, under a name of the reader's own: tag, one word and a tag. take: the
// next bytes of pullImage's.
export async function* imageTar(tag: string, p: ImageParts, take: (n: number) => AsyncIterable<Uint8Array>) {
  const at = (x: Part) => `blobs/sha256/${x.digest.slice(7)}`
  const text = (v: object) => new TextEncoder().encode(JSON.stringify(v))
  const annotations = {
    'io.containerd.image.name': `docker.io/library/${tag}`,
    'org.opencontainers.image.ref.name': tag,
  }
  const files = {
    'oci-layout': text({ imageLayoutVersion: '1.0.0' }),
    'index.json': text({ schemaVersion: 2, manifests: [{ mediaType: p.mediaType, ...p.manifest, annotations }] }),
    'manifest.json': text([{ Config: at(p.config), RepoTags: [tag], Layers: p.layers.map(at) }]),
  }
  for (const [n, b] of Object.entries(files)) yield* entry(n, b.length, [b])
  for (const x of [p.manifest, p.config, ...uniq(p.layers)]) yield* entry(at(x), x.size, take(x.size))
  yield new Uint8Array(1024)
}

// One file of a tar (ustar).
async function* entry(name: string, size: number, body: AsyncIterable<Uint8Array> | Uint8Array[]) {
  const h = new Uint8Array(512),
    put = (at: number, s: string) => h.set(new TextEncoder().encode(s), at)
  put(0, name)
  put(100, '0000644\0')
  put(108, '0000000\0')
  put(116, '0000000\0')
  put(124, size < 8 ** 11 ? `${size.toString(8).padStart(11, '0')}\0` : '')
  put(136, '00000000000\0')
  put(148, '        ')
  put(156, '0')
  put(257, 'ustar\0')
  put(263, '00')
  if (size >= 8 ** 11) throw new Error('a layer over 8 GB')
  put(
    148,
    `${h
      .reduce((a, b) => a + b, 0)
      .toString(8)
      .padStart(6, '0')}\0 `,
  )
  yield h
  yield* body
  if (size % 512) yield new Uint8Array(512 - (size % 512))
}

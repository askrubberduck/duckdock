// blob.read / blob.write: temp files a move relays through the client in chunks (see protocol.ts).
import { randomBytes } from "node:crypto";
import { appendFileSync, closeSync, existsSync, openSync, readdirSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BlobInfo, MAX_MOVE_BYTES, type Params, type Result } from "../protocol.ts";

const TOKEN = /^[0-9a-f]{32}$/;
const CHUNK = 1 << 20;
const MAX_LIVE = 16; // blobs at once: each move holds two, read ones are gone
// A blob untouched this long belongs to a move that died half way; the next create drops it. Mutable for tests.
export const blobLimits = { ttlMs: 60 * 60_000 };

// tmp: hostd's <home>/tmp, wiped at start.
export function createBlobs(tmp: string) {
  // Only a token makes a path: nothing else reaches the file system.
  const path = (token: unknown) => {
    if (typeof token !== "string" || !TOKEN.test(token)) throw new Error("invalid blob token");
    return join(tmp, `blob-${token}`);
  };
  const must = (token: unknown) => {
    const f = path(token);
    if (!existsSync(f)) throw new Error("no such blob (hostd restarted, or it was read to the end)");
    return f;
  };
  const offsetOf = (o: unknown) => {
    if (!Number.isSafeInteger(o) || (o as number) < 0) throw new Error("offset must be a non-negative integer");
    return o as number;
  };
  // An empty blob for hostd itself to fill (export).
  const create = () => {
    const old = Date.now() - blobLimits.ttlMs;
    for (const f of readdirSync(tmp)) {
      if (!f.startsWith("blob-")) continue;
      try {
        if (statSync(join(tmp, f)).mtimeMs < old) rmSync(join(tmp, f), { force: true });
      } catch {} // gone meanwhile
    }
    if (readdirSync(tmp).filter((f) => f.startsWith("blob-")).length >= MAX_LIVE) throw new Error(`${MAX_LIVE} blobs pending already; finish or retry the moves under way`);
    const token = randomBytes(16).toString("hex");
    writeFileSync(path(token), "", { mode: 0o600 });
    return token;
  };
  return {
    create,
    path: must,
    async info(token: string): Promise<BlobInfo> {
      const f = must(token);
      const h = new Bun.CryptoHasher("sha256");
      for await (const c of Bun.file(f).stream()) h.update(c);
      return { token, size: statSync(f).size, sha256: h.digest("hex") };
    },
    remove: (token: string) => rmSync(path(token), { force: true }),
    read(p: Params<"blob.read">): Result<"blob.read"> {
      const f = must(p.token);
      const offset = offsetOf(p.offset);
      const fd = openSync(f, "r");
      let n: number;
      const buf = Buffer.alloc(CHUNK);
      try {
        n = readSync(fd, buf, 0, CHUNK, offset);
      } finally {
        closeSync(fd);
      }
      const eof = offset + n >= statSync(f).size;
      if (eof) rmSync(f, { force: true });
      return { data: buf.subarray(0, n).toString("base64"), eof };
    },
    write(p: Params<"blob.write">): Result<"blob.write"> {
      // Checked before a new blob's file exists, so a bad first write leaves nothing behind.
      const offset = offsetOf(p.offset);
      if (typeof p.data !== "string") throw new Error("data must be base64");
      if (p.token === undefined && offset !== 0) throw new Error("a new blob starts at offset 0");
      const data = Buffer.from(p.data, "base64");
      if (offset + data.length > MAX_MOVE_BYTES) throw new Error(`blob over ${MAX_MOVE_BYTES >> 20} MB`);
      const token = p.token === undefined ? create() : p.token;
      const f = must(token);
      const size = statSync(f).size;
      if (offset !== size) throw new Error(`offset ${offset} is not the blob's end (${size})`);
      appendFileSync(f, data);
      return { token, path: f };
    },
  };
}
export type Blobs = ReturnType<typeof createBlobs>;

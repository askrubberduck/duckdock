// Images sent with a message: checked, then kept at <home>/images/<session>/<sha256>.<ext> until the chat goes.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AdapterImage, IMAGE_MIMES, type ImageMime, type ImageRef, MAX_IMAGE_BYTES, MAX_IMAGES } from "../protocol.ts";

const EXT: Record<ImageMime, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const MAGIC: Record<ImageMime, (b: Buffer) => boolean> = {
  "image/png": (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/gif": (b) => /^GIF8[79]a/.test(b.subarray(0, 6).toString("latin1")),
  "image/webp": (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
};
// The image type its bytes say, if it is one we take.
export const sniff = (b: Buffer) => IMAGE_MIMES.find((m) => MAGIC[m](b));
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

// Decoded and checked, before anything is stored; throws naming the first bad one (1-based).
export function checkImages(v: unknown): { mime: ImageMime; buf: Buffer }[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error("images must be an array");
  if (v.length > MAX_IMAGES) throw new Error(`at most ${MAX_IMAGES} images per message, got ${v.length}`);
  return v.map((x, i) => {
    const n = i + 1;
    if (!IMAGE_MIMES.includes(x?.mime)) throw new Error(`image ${n}: mime must be one of ${IMAGE_MIMES.join(", ")}`);
    if (typeof x.data !== "string" || x.data.length % 4 || !B64.test(x.data)) throw new Error(`image ${n}: data must be base64`);
    if (x.data.length / 4 * 3 > MAX_IMAGE_BYTES + 2) throw new Error(`image ${n} is over ${MAX_IMAGE_BYTES >> 20} MB`);
    const buf = Buffer.from(x.data, "base64");
    if (!buf.length || buf.length > MAX_IMAGE_BYTES) throw new Error(`image ${n} is empty or over ${MAX_IMAGE_BYTES >> 20} MB`);
    if (!MAGIC[x.mime as ImageMime](buf)) throw new Error(`image ${n} is not a ${x.mime}`);
    return { mime: x.mime as ImageMime, buf };
  });
}

export function createImages(home: string) {
  const dirOf = (session: string) => join(home, "images", session);
  return {
    // Writes each (same bytes: same file); refs for the user event, images for the adapter.
    store(session: string, xs: { mime: ImageMime; buf: Buffer }[]): { refs: ImageRef[]; images: AdapterImage[] } {
      if (!xs.length) return { refs: [], images: [] };
      const dir = dirOf(session);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const refs: ImageRef[] = [], images: AdapterImage[] = [];
      for (const { mime, buf } of xs) {
        const id = createHash("sha256").update(buf).digest("hex");
        const path = join(dir, `${id}.${EXT[mime]}`);
        if (!existsSync(path)) writeFileSync(path, buf, { mode: 0o600 });
        refs.push({ id, mime, bytes: buf.length });
        images.push({ mime, data: buf.toString("base64"), path });
      }
      return { refs, images };
    },
    // id is checked here: only a sha256 name under the session's own dir is ever read.
    read(session: string, id: unknown): { mime: ImageMime; data: string } {
      if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) throw new Error("image id must be 64 hex characters");
      for (const mime of IMAGE_MIMES) {
        const path = join(dirOf(session), `${id}.${EXT[mime]}`);
        if (existsSync(path)) return { mime, data: readFileSync(path).toString("base64") };
      }
      throw new Error(`no image ${id} in session ${session}`);
    },
    drop: (session: string) => rmSync(dirOf(session), { recursive: true, force: true }),
  };
}

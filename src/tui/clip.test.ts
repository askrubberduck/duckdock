import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileImage, imagePaths } from "./clip.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

test("a pasted path to an image file: plain, quoted, escaped or file://; anything else is text", async () => {
  const d = await mkdtemp(join(tmpdir(), "dd-clip-"));
  dirs.push(d);
  const p = join(d, "my shot.png");
  await writeFile(p, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
  for (const s of [p, ` '${p}' `, `"${p}"`, p.replace(" ", "\\ "), `file://${encodeURI(p)}`]) expect(imagePaths(s)).toEqual([p]);
  for (const s of ["hello", join(d, "none.png"), `${p} ${p}`, `${p}\nmore`, "my shot.png", d, `'${p}`]) expect(imagePaths(s)).toBeNull();
  // several dragged files: every word an image, or it is text
  const q = join(d, "b.png");
  await writeFile(q, "x");
  expect(imagePaths(`'${p}' ${q} ${p.replace(" ", "\\ ")}`)).toEqual([p, q, p]);
  expect(imagePaths(`'${p}' ${q} notes`)).toBeNull();
  expect(fileImage(p)).toMatchObject({ mime: "image/png", bytes: 70 });
  const fake = join(d, "text.png");
  await writeFile(fake, "not an image");
  expect(() => fileImage(fake)).toThrow(/not a PNG/);
});

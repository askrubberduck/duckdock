// dist/app (bun run app:build) -> dist/app.pack: one gzipped JSON {path: base64}, embedded in the CLI binary for
// `serve --remote` (src/serve/remote.ts). Bun embeds a .js file given to --compile as code, so the app goes as one blob.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const dir = join(import.meta.dir, "../dist/app");
const files: Record<string, string> = {};
for (const e of readdirSync(dir, { recursive: true, withFileTypes: true }))
  if (e.isFile())
    files[join(e.parentPath, e.name).slice(dir.length + 1)] = readFileSync(join(e.parentPath, e.name)).toString(
      "base64",
    );
if (!files["index.html"]) throw new Error(`${dir}: no index.html (bun run app:build first)`);
writeFileSync(join(dir, "../app.pack"), gzipSync(JSON.stringify(files), { level: 9 }));

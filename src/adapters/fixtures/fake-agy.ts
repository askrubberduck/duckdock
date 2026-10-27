// Stand-in for agy: `models` prints a listing; stream-json mode prints antigravity-turn.jsonl's init (with
// --conversation's id when given), then replays the rest for each stdin line, except one whose content is "hang".
// FAKE_AGY_LOG: a file each start's argv is appended to, as a JSON line.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
if (process.env.FAKE_AGY_LOG) appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify(args) + "\n");
if (args[0] === "models") {
  console.error("Fetching available models...");
  console.log("gemini-4-argon-high\tGemini 4 Argon (High)\ngemini-3.8-flash-low\tGemini 3.8 Flash (Low)");
  process.exit(0);
}
const [init, ...turn] = (await Bun.file(join(import.meta.dir, "antigravity-turn.jsonl")).text()).trim().split("\n");
const at = args.indexOf("--conversation");
console.log(at < 0 ? init : init!.replace('"c-1"', JSON.stringify(args[at + 1])));
for await (const line of console) {
  if (!line.trim() || JSON.parse(line).message.content === "hang") continue;
  for (const l of turn) console.log(l);
}

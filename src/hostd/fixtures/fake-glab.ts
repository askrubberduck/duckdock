// Stand-in for `glab` in hostd tests, run by a `glab` shim on PATH. Appends its argv, and what it read on stdin, as a
// JSON line to FAKE_GLAB_LOG. FAKE_GLAB_DATA: a JSON file {"<METHOD> <path>": <answer>, create: "<glab mr create's
// output>"}; an api call it lacks answers GitLab's 404. FAKE_GLAB_AUTH=none: logged out (GitLab's 401).
import { appendFileSync, readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const stdin = argv.includes("--input") ? readFileSync(0, "utf8") : undefined;
appendFileSync(process.env.FAKE_GLAB_LOG!, JSON.stringify({ argv, ...(stdin !== undefined && { stdin }) }) + "\n");
if (process.env.FAKE_GLAB_AUTH === "none") {
  console.error("glab: 401 Unauthorized");
  process.exit(1);
}
const data = JSON.parse(readFileSync(process.env.FAKE_GLAB_DATA!, "utf8"));
if (argv[0] === "mr" && argv[1] === "create") {
  console.log(data.create);
  process.exit(0);
}
// api [--hostname H] [-X M] [-H h] [--input -] <path>: the path is the one argument no flag takes.
const TAKES = new Set(["--hostname", "-X", "-H", "--input"]);
let method = "GET",
  path = "";
for (let i = 1; i < argv.length; i++) {
  if (argv[i] === "-X") method = argv[i + 1]!;
  if (TAKES.has(argv[i]!)) i++;
  else path = argv[i]!;
}
const answer = data[`${method} ${path}`];
if (answer === undefined) {
  console.error(`glab: 404 Not Found (${method} ${path})`);
  process.exit(1);
}
console.log(typeof answer === "string" ? answer : JSON.stringify(answer));

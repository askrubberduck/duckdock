// Stand-in for `gh` in hostd tests, run by a `gh` shim on PATH. Appends its argv as a JSON line to FAKE_GH_LOG.
// FAKE_GH_PRS: a JSON file {open: [...], merged: [...], view: {"<n>": {...}}, log: "<run view --log-failed output>",
// rerunFail: ["<run>"], graphql: {...}, graphqlFail: true} in gh's --json shapes; api graphql prints graphql, else no
// threads; graphqlFail: it fails, as GHES does on a field it lacks (stackEntry).
// A read of stdin (an argument "-") goes to FAKE_GH_LOG.in.
// FAKE_GH_AUTH=none: logged out (exit 4, as gh does).
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
if (process.env.FAKE_GH_LOG) appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(argv) + "\n");
if (process.env.FAKE_GH_AUTH === "none") {
  console.error("To get started with GitHub CLI, please run:  gh auth login");
  process.exit(4);
}
const data = JSON.parse(readFileSync(process.env.FAKE_GH_PRS!, "utf8"));
const [cmd, sub, n] = argv;
if (argv.includes("-")) writeFileSync(`${process.env.FAKE_GH_LOG}.in`, readFileSync(0, "utf8"));
if (cmd === "pr" && sub === "list") console.log(JSON.stringify(data[argv[argv.indexOf("--state") + 1]!] ?? []));
else if (cmd === "pr" && sub === "view" && data.view?.[n!]) console.log(JSON.stringify(data.view[n!]));
else if (cmd === "pr" && sub === "ready" && data.view?.[n!]) console.log(`✓ Pull request #${n} is marked as "ready for review"`);
else if (cmd === "pr" && sub === "merge" && data.view?.[n!]) console.log(`✓ Squashed and merged pull request #${n}`);
else if (cmd === "stack" && sub === "merge" && data.view?.[n!]) console.log(`✓ Merged the stack up to #${n}`);
else if (cmd === "pr" && ["edit", "comment", "update-branch", "close"].includes(sub!) && data.view?.[n!]) process.exit(0);
else if (cmd === "api" && sub === "graphql" && data.graphqlFail) {
  console.error("gh: Field 'stackEntry' doesn't exist on type 'PullRequest'");
  process.exit(1);
} else if (cmd === "api" && sub === "graphql")
  console.log(
    JSON.stringify(data.graphql ?? { data: { viewer: { login: "me" }, repository: { pullRequest: { reviewThreads: { nodes: [] } } } } }),
  );
else if (cmd === "run" && sub === "view" && data.log) console.log(data.log);
else if (cmd === "run" && sub === "rerun" && (data.rerunFail ?? []).includes(n)) {
  console.error(`run ${n} cannot be rerun`);
  process.exit(1);
} else if (cmd === "run" && sub === "rerun") process.exit(0);
else {
  console.error(`no pull requests found for ${n}`);
  process.exit(1);
}

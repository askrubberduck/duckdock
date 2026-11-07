#!/bin/sh
# Claude Code PostToolUse hook (.claude/settings.json): formats the edited TS file and lints it.
# Exit 2 hands the lint errors back to the agent; formatting is silent.
f=$(bun -e 'const j = await Bun.stdin.json(); console.log(j.tool_input?.file_path ?? "")')
case "$f" in *.ts | *.tsx) ;; *) exit 0 ;; esac
[ -f "$f" ] || exit 0
bin="$(dirname "$0")/../node_modules/.bin"
"$bin/oxfmt" "$f" >/dev/null 2>&1
out=$("$bin/oxlint" --type-aware -f unix "$f" 2>&1) || { echo "$out" >&2; exit 2; }
#!/bin/sh
# Claude Code PostToolUse hook (.claude/settings.json): formats the edited TS file and lints it.
# Exit 2 hands the lint errors back to the agent; formatting is silent.
f=$(bun -e 'const j = await Bun.stdin.json(); console.log(j.tool_input?.file_path ?? "")')
case "$f" in *.ts | *.tsx) ;; *) exit 0 ;; esac
[ -f "$f" ] || exit 0
bin="$(dirname "$0")/../node_modules/.bin"
"$bin/oxfmt" "$f" >/dev/null 2>&1
out=$("$bin/oxlint" --type-aware -f unix "$f" 2>&1) || { echo "$out" >&2; exit 2; }

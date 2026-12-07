#!/bin/sh
# Stand-in for `claude auth login` and `claude auth status --json`, as Claude Code 2.1.332 printed them in a pty
# (recorded 2026-12-07): the code page in an OSC 8 link, the paste prompt, "Couldn't log in: …" with exit 0 for a
# wrong code. FAKE_CLAUDE_LOGIN_DIR: where the argv goes (argv) and the login lands (in). "bad" is the wrong code.
d=${FAKE_CLAUDE_LOGIN_DIR:?}
if [ "$2" = status ]; then
  if [ -f "$d/in" ]; then echo '{"loggedIn": true, "authMethod": "claude.ai"}'; else echo '{"loggedIn": false}'; fi
  exit 0
fi
echo "$*" > "$d/argv"
u='https://claude.ai/oauth/authorize?code=true&client_id=fake&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback'
printf 'Opening browser to sign in\342\200\246\r\nIf the browser didn'"'"'t open, visit:\r\n\033]8;;%s\007%s\033]8;;\007\r\nPaste code here if prompted > ' "$u" "$u"
read -r code
printf 'Signing in\342\200\246\r\n'
case $code in
  bad*) printf "Couldn't log in: That code wasn't accepted. Sign in again to get a new code.\r\n" ;;
  *) : > "$d/in"; printf 'Login successful.\r\n' ;;
esac
exit 0

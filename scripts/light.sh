#!/bin/sh
# One light run (check, test:ui) per machine at a time: each takes 2 GB for seconds, and several chats start them at
# once. Not test.sh's lock: a check would wait minutes for a full zone. So one light and one heavy run go side by side.
. "$(dirname "$0")/lock.sh"
lock duckdock-light
exec "$@"

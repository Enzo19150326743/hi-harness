#!/usr/bin/env bash
# Run from packages/memory/evals/hh-conversation-replay in a built checkout.
set -euo pipefail
umask 077
: "${ABD_HH_HOME:?Set ABD_HH_HOME to a local GTE model home}"
ABD_CODEX=$(command -v codex)
export ABD_CODEX
dir=local/abd/live
if [[ -e local/abd ]]; then
  echo "Use a fresh checkout or archive local/abd before starting another independent run." >&2
  exit 1
fi
python3 case14.py
python3 original-context/prepare.py
node original-context/embed.mjs
node original-context/server.mjs > "$dir/server.log" 2>&1 &
server=$!
cleanup() {
  kill "$server" 2>/dev/null || true
  wait "$server" || true
  rm -f "$dir/connection.json"
}
trap cleanup EXIT
for _ in {1..120}; do
  if [[ -s "$dir/connection.json" ]]; then break; fi
  kill -0 "$server"
  sleep 1
done
test -s "$dir/connection.json"
python3 original-context/run.py
python3 original-context/judge.py
node original-context/check.mjs
python3 original-context/analyze.py
python3 original-context/report.py --local

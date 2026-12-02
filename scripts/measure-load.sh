#!/usr/bin/env bash
# Times app functions on the running dev server (npm start), one call at a time, from the command line,
# so no page is loading beside them. Usage: scripts/measure-load.sh <days> <function> [<function> ...]
# Prints status, seconds, size and (when the function returns it) the backend's own stage timings.
set -u
days="$1"; shift
to=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
from=$(date -u -v-"${days}"d +%Y-%m-%dT%H:%M:%S.000Z 2>/dev/null || date -u -d "-${days} days" +%Y-%m-%dT%H:%M:%S.000Z)
for fn in "$@"; do
  out=$(mktemp)
  res=$(curl -s -o "$out" -w "%{http_code} %{time_total} %{size_download}" -X POST "http://localhost:3000/api/$fn" \
    -H 'Content-Type: application/json' -d "{\"from\":\"$from\",\"to\":\"$to\"}")
  stages=$(python3 -c 'import json,sys
try:
  d=json.load(open(sys.argv[1])).get("diagnostics")
  print(", ".join(f"{k} {v/1000:.1f}s" for k,v in d["stagesMs"].items()) if d else "")
except Exception: print("")' "$out")
  echo "$fn ${days}d  status/seconds/bytes: $res  $stages"
  rm -f "$out"
done

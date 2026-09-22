#!/usr/bin/env bash
set -euo pipefail

cd /root/iva
set -a
. ./.env
set +a

if [ -z "${TAVILY_API_KEY:-}" ]; then
  printf '%s\n' 'provider=tavily' 'key=missing' 'search_ok=no'
  exit 1
fi

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
payload=$(jq -nc --arg key "$TAVILY_API_KEY" '{api_key:$key,query:"OpenAI",max_results:1}')
status=$(curl -sS -m 30 -o "$tmp" -w '%{http_code}' https://api.tavily.com/search \
  -H 'Content-Type: application/json' --data-binary "$payload")
results=$(jq -r 'if (.results | type) == "array" then (.results | length) else 0 end' "$tmp")
has_error=$(jq -r 'has("error")' "$tmp")
printf 'provider=tavily\nhttp_status=%s\nresults=%s\napi_error=%s\n' "$status" "$results" "$has_error"
if [ "$status" != 200 ] || [ "$results" -lt 1 ] || [ "$has_error" = true ]; then
  exit 1
fi

#!/usr/bin/env bash
set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/deployment_target.sh"
context_base_url="${ATLAS_CONTEXT_BASE_URL:-$remote_url}"
if [[ "${1:-}" == "--base-url" ]]; then
  context_base_url="${2:-}"
elif [[ $# -gt 0 ]]; then
  echo "usage: $0 [--base-url http://host:port]" >&2
  exit 2
fi
if [[ ! "$context_base_url" =~ ^https?://[^[:space:]]+$ ]]; then
  echo "base URL must be an http(s) URL without whitespace" >&2
  exit 2
fi
for command_name in curl jq; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "$command_name is required" >&2
    exit 1
  fi
done

fetch_json() {
  curl -fsS --max-time 15 "${context_base_url%/}$1"
}

status_json="$(fetch_json /api/v1/status)"
health_text="$(fetch_json /health)"

jq -n \
  --arg generated_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --argjson status "$status_json" \
  --arg health "$health_text" '
  {
    version: "atlas-llm-context-v1",
    generated_at: $generated_at,
    source: "read_only_runtime_apis",
    safety: {credentials_included: false, raw_incidents_included: false, feature_values_included: false},
    runtime: {
      version: ($status.version // $status.data.version // null),
      commit: ($status.commit // $status.data.commit // null),
      build_time: ($status.build_time // $status.data.build_time // null),
      health: $health
    }
  }'

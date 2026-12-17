#!/usr/bin/env bash
set -euo pipefail
# Legacy entry point. Publish only committed source and never overwrite local config.
exec python3 "$(dirname "$0")/push_source_remotes.py" "$@"

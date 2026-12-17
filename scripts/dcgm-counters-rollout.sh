#!/usr/bin/env bash
# Run on the deployment host: dcgm-counters-rollout.sh MODE IP_LIST [PARALLEL]
set -euo pipefail
mode=${1:?mode required}
list=${2:?IP list required}
parallel=${3:-24}
case "$mode" in apply|dryrun|status|rollback) ;; *) exit 2;; esac
tool=$(dirname "$(realpath "$0")")/dcgm-counters-node.sh
csv=/ops/atlas/dcgm-counters-atlas-v1.csv
archive=/data/backup/atlas-dcgm
log=/ops/atlas/logs/dcgm-counters-$mode.log
umask 077
mkdir -p "$archive" "$(dirname "$log")"
touch "$log"
[[ $(md5sum "$csv" | cut -d' ' -f1) == 9f4d78a411f99b21838ed23f63549b6c ]]
remote_run() {
  local ip=$1 action=$2
  {
    cat <<'SETUP'
set -e
ATLAS_DCGM_WORK=$(mktemp -d /dev/shm/atlas-dcgm.XXXXXXXX)
export ATLAS_DCGM_WORK
test -d "$ATLAS_DCGM_WORK"
trap 'rm -rf -- "$ATLAS_DCGM_WORK"' EXIT
trap 'exit 1' HUP INT TERM
SETUP
    if [[ $action != status && $action != rollback ]]; then
      echo "base64 -d > \"\$ATLAS_DCGM_WORK/new.csv\" <<'CSV'"
      base64 "$csv"
      echo CSV
    fi
    echo 'set +e'
    cat "$tool"
  } | timeout 400 ssh -o BatchMode=yes -o ConnectTimeout=8 "root@$ip" "bash -s -- $action"
}
one() (
  set -euo pipefail
  local ip=$1 dest out
  [[ $ip =~ ^[0-9]+(\.[0-9]+){3}$ ]] || exit 2
  # A fresh snapshot is fully received and checked before a change is allowed.
  if [[ $mode == apply || $mode == dryrun ]]; then
    mkdir -p "$archive/$ip"
    dest=$(mktemp "$archive/$ip/$mode-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXXXX")
    if ! remote_run "$ip" snapshot > "$dest" || ! tar tzf "$dest" | grep -Fx orig-counters.csv >/dev/null; then
      mv "$dest" "$dest.failed"
      echo "$ip snapshot failed" >&2
      exit 1
    fi
    mv "$dest" "$dest.tar.gz"
  fi
  if out=$(remote_run "$ip" "$mode"); then
    echo "$(date -Is) $ip OK $out" | tee -a "$log"
  else
    echo "$(date -Is) $ip FAIL $out" | tee -a "$log" >&2
    exit 1
  fi
)
export -f one remote_run
export mode csv tool archive log
awk 'NF && $1 !~ /^#/ {print $1}' "$list" | while read -r ip; do
  if [[ $mode == status ]] || ! grep -Fq " $ip OK " "$log"; then echo "$ip"; fi
done | xargs -r -P "$parallel" -n 1 bash -c 'one "$1"' _

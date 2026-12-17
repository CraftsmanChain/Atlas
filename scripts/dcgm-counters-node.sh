#!/bin/bash
# Atlas WP2 node-side tool (D-G9) v2. Invoked over stdin by dcgm-counters-rollout.sh.
# Scope: only OUR host dcgm-exporter that listens on :9400 (systemd unit dcgm_exporter.service [variant A]
# or nvidia_dcgm_exporter.service [variant B]). Never touches drivers, k8s, the customer exporter
# (/usr/bin/dcgm-exporter in a container), node reboot, or the other (inactive/failed) unit.
set -uo pipefail
MODE=$1
case "$MODE" in status|rollback|snapshot|apply|dryrun) ;; *) exit 2;; esac
D=${ATLAS_DCGM_WORK:?use dcgm-counters-rollout.sh on the deployment host}
NEW=$D/new.csv
F=/etc/atlas/dcgm-counters-atlas-v1.csv
EXPECTED_ORIG_MD5=0819b1715ccd40369ac1ed9ed6ca37a7

line() { echo "$(hostname) $*"; }
ngpu=$(timeout 20 nvidia-smi -L 2>/dev/null | grep -c '^GPU ')
if { [ "${1:-}" = apply ] || [ "${1:-}" = dryrun ]; } && [ "$ngpu" -lt 1 ]; then line "SKIP nvidia-smi gave no GPUs within 20s (driver hung or GPUs missing) - not touching this node"; exit 3; fi
series() { curl -s --max-time 10 localhost:9400/metrics | grep -c "^$1{"; }

# --- find which unit owns :9400 (or which unit carries our drop-in, for rollback/status) ---
UNIT=""
for u in dcgm_exporter.service nvidia_dcgm_exporter.service; do
  [ -f /etc/systemd/system/$u.d/atlas-counters.conf ] && UNIT=$u
done
if [ -z "$UNIT" ]; then
  pid=$(ss -ltnp 2>/dev/null | awk '$4 ~ /:9400$/' | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)
  [ -n "$pid" ] && UNIT=$(grep -o '[a-z_]*dcgm_exporter\.service' /proc/$pid/cgroup | head -1)
fi
case "$UNIT" in dcgm_exporter.service|nvidia_dcgm_exporter.service) ;; *) line "SKIP no supported unit owns :9400 (unit='$UNIT')"; exit 3;; esac
DROPIN=/etc/systemd/system/$UNIT.d/atlas-counters.conf
mainpid=$(systemctl show -p MainPID --value $UNIT)

if [ "$MODE" = status ]; then
  line "unit=$UNIT active=$(systemctl is-active $UNIT) dropin=$([ -f $DROPIN ] && echo yes || echo no) md5=$([ -f $F ] && md5sum $F | cut -d' ' -f1 || echo none) xid=$(series DCGM_FI_DEV_XID_ERRORS)/$ngpu"; exit 0
fi
if [ "$MODE" = rollback ]; then
  rm -f $DROPIN; systemctl daemon-reload; systemctl restart $UNIT
  for i in $(seq 1 24); do sleep 5; [ "$(series DCGM_FI_DEV_XID_ERRORS)" -ge "$ngpu" ] && break; done
  line "ROLLED BACK unit=$UNIT active=$(systemctl is-active $UNIT) xid_series=$(series DCGM_FI_DEV_XID_ERRORS)/$ngpu"; exit 0
fi

# --- dryrun / apply: derive exe and effective original counters file from the RUNNING process ---
[ -f $DROPIN ] && [ "$MODE" = apply ] && { line "ALREADY applied unit=$UNIT md5=$(md5sum $F | cut -d' ' -f1)"; exit 0; }
[ "$(systemctl is-active $UNIT)" = active ] && [ "$mainpid" -gt 0 ] || { line "SKIP $UNIT not active"; exit 3; }
for o in dcgm_exporter.service nvidia_dcgm_exporter.service; do
  [ $o = $UNIT ] && continue
  st=$(systemctl is-active $o 2>/dev/null); case "$st" in active|activating|reloading) line "SKIP other unit $o is $st (would race for :9400) - needs manual review"; exit 4;; esac
done
EXE=$(readlink -f /proc/$mainpid/exe); CWD=$(readlink -f /proc/$mainpid/cwd)
ARGS=$(tr '\0' ' ' < /proc/$mainpid/cmdline)
ORIG=$(echo "$ARGS" | grep -oE -- '(-f|--collectors)[ =][^ ]+' | head -1 | sed -E 's/^(-f|--collectors)[ =]//')
[ -z "$ORIG" ] && ORIG=/etc/dcgm-exporter/default-counters.csv
case "$ORIG" in /*) ;; *) ORIG=$CWD/$ORIG;; esac
echo "$ARGS" | grep -qE -- '(^| )(-a|--address)[ =]' && ! echo "$ARGS" | grep -qE -- '(-a|--address)[ =]:9400( |$)' && { line "SKIP unexpected --address in '$ARGS'"; exit 4; }
echo "$ARGS" | grep -qE -- ' -(r|-remote-hostengine-info|c|-collect-interval|k|-kubernetes)' && { line "SKIP unexpected extra flags in '$ARGS' - needs manual review"; exit 4; }
if [ "$MODE" = snapshot ]; then
  set -e
  cp -L -- "$ORIG" "$D/orig-counters.csv"
  systemctl cat "$UNIT" > "$D/unit.txt"
  echo "$UNIT $EXE $ARGS" > "$D/process.txt"
  curl -fsS --max-time 20 localhost:9400/metrics > "$D/metrics-9400-snapshot.txt"
  tar -C "$D" -czf - orig-counters.csv unit.txt process.txt metrics-9400-snapshot.txt
  exit
fi
om=$(md5sum "$ORIG" 2>/dev/null | cut -d' ' -f1)
[ "$om" = "$EXPECTED_ORIG_MD5" ] || { line "SKIP effective counters $ORIG md5 '$om' != expected"; exit 4; }
[ "$(head -c $(stat -c%s "$ORIG") $NEW | md5sum | cut -d' ' -f1)" = "$om" ] || { line "SKIP new file is not original+additions"; exit 5; }

if [ "$MODE" = dryrun ]; then
  grep -v '^DCGM_FI_PROF_' $NEW > $D/dryrun-counters.csv
  timeout 90 $EXE --address=127.0.0.1:9499 -f $D/dryrun-counters.csv > $D/dryrun.log 2>&1 &
  sleep 60; curl -s --max-time 20 127.0.0.1:9499/metrics > $D/metrics-9499.txt; wait
  line "DRYRUN unit=$UNIT exe=$EXE link_gen=$(grep -c '^DCGM_FI_DEV_PCIE_LINK_GEN{' $D/metrics-9499.txt) xid=$(grep -c '^DCGM_FI_DEV_XID_ERRORS{' $D/metrics-9499.txt)/$ngpu"; exit 0
fi

# apply
mkdir -p /etc/atlas && install -m 644 "$NEW" "$F" || exit 5
mkdir -p /etc/systemd/system/$UNIT.d
cat > $DROPIN <<EOC
# Atlas GPU health project (D-G9, 2026-11-25). Only changes the counters file path.
# Rollback: rm this file; systemctl daemon-reload; systemctl restart $UNIT
[Service]
ExecStart=
ExecStart=$EXE --address=:9400 -f $F
EOC
rollback_now() {  # $1 = reason
  line "APPLY FAILED unit=$UNIT reason=$1 (active=$(systemctl is-active $UNIT) link_gen=$c xid=$x gpus=$ngpu) -> auto rollback"
  rm -f $DROPIN; systemctl daemon-reload; systemctl restart $UNIT
  for j in $(seq 1 24); do sleep 5; [ "$(series DCGM_FI_DEV_XID_ERRORS)" -ge "$ngpu" ] && break; done
  line "ROLLBACK-DONE unit=$UNIT active=$(systemctl is-active $UNIT) xid_series=$(series DCGM_FI_DEV_XID_ERRORS)/$ngpu"; exit 6
}
c=0; x=0
systemctl daemon-reload; systemctl restart $UNIT
# Stage 1 (hard limit 30 s): the service must be up. Fails fast if not active, not listening on :9400,
# or crashed/restarted again. Metrics content is NOT judged here (first collection takes 30-40 s).
up=0
for i in $(seq 1 15); do   # 15 x 2 s = 30 s
  sleep 2
  st=$(systemctl is-active $UNIT)
  case "$st" in failed|inactive) rollback_now "unit-$st-after-$((i*2))s";; esac
  [ "$(systemctl show -p NRestarts --value $UNIT)" != "0" ] && rollback_now "crash-restart-after-$((i*2))s"   # a manual restart resets NRestarts to 0; >0 means systemd had to auto-restart it
  if [ "$st" = active ] && ss -ltn 2>/dev/null | awk '$4 ~ /:9400$/' | grep -q .; then up=$((up+1)); else up=0; fi
  [ $up -ge 2 ] && break    # active and listening on two consecutive polls
done
[ $up -ge 2 ] || rollback_now "not-listening-on-9400-within-30s"
# Gate 2 (same 30 s budget, user decision 11-25 23:05): /metrics must answer HTTP 200 (= Prometheus gets up=1).
# Metric content (new fields, XID coverage) is NOT judged per node; it is verified fleet-wide from VM after the rollout.
code=000
for k in 1 2 3 4 5; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 localhost:9400/metrics)
  [ "$code" = 200 ] && break
  [ "$(systemctl is-active $UNIT)" = active ] || rollback_now "unit-went-down-during-metrics-check"
  sleep 1
done
[ "$code" = 200 ] || rollback_now "metrics-http-$code"
line "APPLIED unit=$UNIT md5=$(md5sum $F | cut -d' ' -f1) metrics_http=200 gpus=$ngpu at $(date '+%F %T')"

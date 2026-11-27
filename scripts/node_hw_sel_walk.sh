#!/usr/bin/env bash
# Read-only SEL walk for BMCs whose "first entry" pointer is broken when the SEL is full. 2026-11-27.
#
# Finding (memory plan v1.2 section 7.1 (1), confirmed 2026-11-27 on GOOXI 10.80.174.190/221/225/245, BMC FW 1.14):
# with the SEL full (Entries 1364, Free Space 0), Get SEL Entry for record id 0x0000 ("first") fails with 0xCB, so
# `ipmitool sel elist/list` and ipmi_exporter list nothing, but the records are all there: Get SEL Entry 0xFFFF (last)
# and any real id work. This script reads every record by id (range [last - entries - PAD, last]) with
# `ipmitool sel get`, archives the verbose output with sha256, and converts it to the collector's sel.tsv / selraw.tsv
# row formats so the records can enter the ledger before node_hw_sel_rotate.sh clears the SEL.
#
# Usage (deploy node): node_hw_sel_walk.sh <ip> <out_dir>
#   writes <out_dir>/<ip>.walk.txt.gz (+ .sha256), <ip>.sel.tsv, <ip>.selraw.tsv, prints "ip entries read last_id"
# Only reads (Get SEL Info / Get SEL Entry). Never clears or writes anything on the node.
set -euo pipefail
IP="${1:?ip}"; OUT="${2:?out dir}"; PAD="${ATLAS_SEL_WALK_PAD:-300}"
mkdir -p "$OUT"
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new)
"${SSH[@]}" "root@$IP" "PAD=$PAD bash -s" > "$OUT/$IP.walk.txt" 2>&1 <<'REMOTE'
set -u
info=$(ipmitool raw 0x0a 0x40) || { echo "#ERR sel_info"; exit 1; }
echo "#INFO $info"
set -- $info; entries=$((16#$3$2))
last=$(ipmitool raw 0x0a 0x43 0x00 0x00 0xff 0xff 0x00 0xff 2>&1 | tr -d '\n') || true
echo "#LAST $last"
set -- $last; [ $# -ge 4 ] || { echo "#ERR no_last"; exit 1; }
lastid=$((16#$4$3))
lo=$((lastid - entries - PAD)); [ $lo -lt 1 ] && lo=1
echo "#RANGE entries=$entries last=$lastid lo=$lo"
ids=(); for ((i=lo; i<=lastid; i++)); do ids+=("$(printf '0x%04x' $i)"); done
for ((k=0; k<${#ids[@]}; k+=200)); do ipmitool sel get "${ids[@]:k:200}" 2>&1 | grep -v '^Get SEL Entry .* command failed: Requested sensor, data, or record not found$'; done
echo "#END"
REMOTE
gzip -f "$OUT/$IP.walk.txt"
sha256sum "$OUT/$IP.walk.txt.gz" | awk '{print $1}' > "$OUT/$IP.walk.txt.gz.sha256"
zcat "$OUT/$IP.walk.txt.gz" | awk -F' *: ' -v ip="$IP" -v sel="$OUT/$IP.sel.tsv" -v raw="$OUT/$IP.selraw.tsv" '
  function flush() { if (id != "") { split(ts, t, " "); d = (dirn ~ /Deassertion/) ? "Deasserted" : "Asserted";
      s = st; if (sn != "" && sn != "00") s = st " #0x" sn
      printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\n", ip, hid, t[1], t[2], s, desc, d > sel
      if (st ~ /^Memory/) printf "%s\t%s\t%s\t%s\n", ip, id, sn, ed > raw; n++ }; id = "" }
  /^SEL Record ID/ { flush(); id = tolower($2); hid = id; sub(/^0+/, "", hid); if (hid == "") hid = "0"; st = sn = ed = desc = dirn = ts = "" }
  /^ *Timestamp/ { ts = $2 } /^ *Sensor Type/ { st = $2 } /^ *Sensor Number/ { sn = tolower($2) }
  /^ *Event Direction/ { dirn = $2 } /^ *Event Data/ { ed = tolower($2) } /^ *Description/ { desc = $2 }
  /^#RANGE/ { match($0, /entries=[0-9]+/); ent = substr($0, RSTART + 8, RLENGTH - 8)
              match($0, /last=[0-9]+/); last = substr($0, RSTART + 5, RLENGTH - 5) }
  END { flush(); printf "%s %s %d %s\n", ip, ent, n, last }' 2>/dev/null || true

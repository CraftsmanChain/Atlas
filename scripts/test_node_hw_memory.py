#!/usr/bin/env python3
"""Fixture tests for the memory line v1.2 (rules node-hw-rules-v2.4, ledger hw-ledger-v1.1).

Run: python3 -m unittest scripts/test_node_hw_memory.py   (stdlib only; VictoriaMetrics is switched off)
"""
import gzip, json, os, shutil, subprocess, sys, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from unittest.mock import patch
import node_hw_ledger as L  # noqa: E402
import node_hw_mem_rules as R  # noqa: E402
from node_hw_fleet_report import memory_readings, interval_changes  # noqa: E402

GOO, H3C, XF = "10.0.0.1", "10.0.0.2", "10.0.0.3"


def goo_dimms(swap_sn=None):
    out = []
    for cpu in (0, 1):
        for ch in "ABCDEFGH":
            for i in (0, 1):
                sn = "G%d%s%d" % (cpu, ch, i)
                if swap_sn and sn == swap_sn[0]:
                    sn = swap_sn[1]
                out.append([GOO, "DIMM %d" % i, "32 GB", "Samsung", sn, "M321R4GA3BB6", "4800 MT/s", "P%d CHANNEL %s" % (cpu, ch), "4800 MT/s", "2"])
    return out


def write_day(root, day, sel, selraw, dimms, nodes_extra="", selinfo=None, redfish=None, kern=None):
    d = os.path.join(root, day)
    os.makedirs(os.path.join(d, "nodes"), exist_ok=True)
    nodes = [(GOO, "gpu_node", "goo"), (H3C, "cpu_node", "h3c"), (XF, "cpu_node", "xf")]
    with open(os.path.join(d, "nodes.tsv"), "w") as f:
        f.write("".join("%s\t%s\t%s\n" % n for n in nodes))
    with open(os.path.join(d, "status.tsv"), "w") as f:
        f.write("ip\tkind\tssh_rc\tstatus\tflags\n")
        f.write("%s\tgpu_node\t0\tok\tsel_full\n%s\tcpu_node\t0\tok\t\n%s\tcpu_node\t0\tok\t\n" % (GOO, H3C, XF))
    for name in ("excluded.tsv", "followup.tsv", "smart.tsv", "storcli.tsv"):
        open(os.path.join(d, name), "w").close()
    with open(os.path.join(d, "sel.tsv"), "w") as f:
        f.write("".join("\t".join(r) + "\n" for r in sel))
    with open(os.path.join(d, "selraw.tsv"), "w") as f:
        f.write("".join("\t".join(r) + "\n" for r in selraw))
    with open(os.path.join(d, "dimm.tsv"), "w") as f:
        f.write("".join("\t".join(r) + "\n" for r in dimms))
    with open(os.path.join(d, "board.tsv"), "w") as f:
        f.write("%s\tGOOXI\tG3DCTR-B PCBA\n%s\tH3C\tRS33M2C9S\n%s\tXFUSION\tBC16MBSBA\n" % (GOO, H3C, XF))
    with open(os.path.join(d, "kern.tsv"), "w") as f:
        f.write("".join("\t".join(r) + "\n" for r in (kern or [])))
    with open(os.path.join(d, "selinfo.tsv"), "w") as f:
        f.write("ip\tentries\tused_pct\tfree_bytes\tlast_add\tlast_del\toverflow\tbmc_time\tnode_time\tsel_records\ttime_invalid\n")
        for ip, (ent, ld) in (selinfo or {}).items():
            f.write("%s\t%s\t\t\t\t%s\t\t\t\t%s\t0\n" % (ip, ent, ld, ent))
    for ip, hc in ((GOO, 0), (H3C, 0), (XF, 0)):
        txt = "##META\ncollector=node-hw-collect-v2\nproduct=X\n##MEM\nMemTotal:       1056000000 kB\nHardwareCorrupted:  %d kB\n%s##END\n" % (hc, nodes_extra)
        with gzip.open(os.path.join(d, "nodes", ip + ".txt.gz"), "wt") as f:
            f.write(txt)
    if redfish:
        with open(os.path.join(d, "redfish-mem.json"), "w") as f:
            json.dump({"schema": "node-hw-redfish-mem-v1", "generated_at": day + "T01:00:00+08:00", "targets": redfish}, f)
    return d


class MemoryV12(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.root = os.path.join(self.tmp, "daily")
        self.led = os.path.join(self.tmp, "ledger")
        os.makedirs(self.root)
        os.makedirs(self.led)
        self.env = dict(os.environ, ATLAS_HW_VM_OFF="1", ATLAS_HW_LEDGER_ROOT=self.led,
                        ATLAS_HW_EXCLUDE_FILE=os.path.join(self.tmp, "none.tsv"),
                        ATLAS_HW_MEM_PLATFORMS=os.path.join(HERE, "..", "configs", "node-hw-mem-platforms.tsv"))
        self._old_root = os.environ.get("ATLAS_HW_LEDGER_ROOT")
        os.environ["ATLAS_HW_LEDGER_ROOT"] = self.led  # the ledger reads in this process see the same files

    def tearDown(self):
        if self._old_root is None:
            os.environ.pop("ATLAS_HW_LEDGER_ROOT", None)
        else:
            os.environ["ATLAS_HW_LEDGER_ROOT"] = self._old_root
        shutil.rmtree(self.tmp)

    def run_report(self, day_dir):
        p = subprocess.run([sys.executable, os.path.join(HERE, "node_hw_fleet_report.py"), day_dir], env=self.env,
                           capture_output=True, text=True)
        self.assertEqual(p.returncode, 0, p.stderr)
        with open(os.path.join(day_dir, "fleet-hw.json")) as f:
            return json.load(f)

    def test_parse_sel_row(self):
        r, why = L.parse_sel_row("1", "Pre-Init", "0000000123", "Memory #0xd3", "Correctable ECC", "Asserted", "2026-11-27")
        self.assertEqual((r["kind"], r["time_valid"], r["bmc_date"]), ("ce", "0", "Pre-Init"))
        r, _ = L.parse_sel_row("2", "11/26/2026", "1:00:00", "Memory #0xd3", "Correctable ECC logging limit reached", "Asserted", "2026-11-27")
        self.assertEqual(r["kind"], "limit")
        r, _ = L.parse_sel_row("3", "01/01/2000", "1:00:00", "Memory", "Uncorrectable ECC", "Asserted", "2026-11-27")
        self.assertEqual((r["kind"], r["time_valid"]), ("ue", "0"))
        r, why = L.parse_sel_row("4", "11/26/2026", "1:00:00", "Memory #0xd3", "Correctable ECC", "Deasserted", "2026-11-27")
        self.assertEqual((r, why), (None, "deasserted"))
        _, why = L.parse_sel_row("5", "11/26/2026", "1:00:00", "Temperature #0x1", "Upper critical", "Asserted", "2026-11-27")
        self.assertEqual(why, "not_memory")
        _, why = L.parse_sel_row("6", "Pre-Init", "0000028844", "Memory CPU1_DIMM_A1", "Presence Detected", "Asserted", "2026-11-27")
        self.assertEqual(why, "benign")

    def test_channel_of(self):
        self.assertEqual(R.channel_of({"slot": "DIMM 0", "bank": "P1 CHANNEL C"}), ("1", "C"))
        self.assertEqual(R.channel_of({"slot": "P1-DIMMA2", "bank": ""}), ("1", "A"))
        self.assertEqual(R.channel_of({"slot": "DIMM_J1", "bank": ""}), ("1", "J"))
        self.assertEqual(R.channel_of({"slot": "CPU1_DIMM_B0", "bank": ""}), ("1", "B"))

    def test_platform_matrix_default_limited(self):
        m, ver = R.load_platforms(self.env["ATLAS_HW_MEM_PLATFORMS"])
        self.assertEqual(ver, "mem-platforms-v1")
        self.assertEqual(R.platform_of(m, "H3C RS33M2C9SA", "")["ce_source"], "sel_inband")
        self.assertEqual(R.platform_of(m, "OEM BC16MBSBA", "")["ce_source"], "none")
        self.assertIsNone(R.platform_of(m, "Unknown Board X", ""))

    def test_bank_column_added_is_not_dimm_missing(self):
        # 2026-11-25: dimm.tsv gained the Bank Locator column; the day before had none. Same slots -> no MEM-S1.
        old = [[XF, "DIMM000", "64 GB", "Samsung", "S1", "M3", "4800 MT/s"], [XF, "DIMM120", "64 GB", "Samsung", "S2", "M3", "4800 MT/s"]]
        new = [r + ["NODE 1", "4800 MT/s", "2"] for r in old]
        # GOOXI: 'DIMM 0' / 'DIMM 1' repeat per channel; without the bank they must not be read as SN swaps,
        # and a listing in a different order is not a swap either
        goo_old = [r[:7] for r in goo_dimms()]
        self.run_report(write_day(self.root, "2026-11-24", [], [], old + goo_old[::-1]))
        rep = self.run_report(write_day(self.root, "2026-11-25", [], [], new + goo_dimms()))
        x = {m["ip"]: m for m in rep["memory"]}[XF]
        self.assertNotIn("mem_s1_dimm_missing", x.get("hits", []))
        self.assertNotIn("mem_s1_dimm_missing", {m["ip"]: m for m in rep["memory"]}[GOO].get("hits", []))
        self.assertEqual(L._read("dimm_replacements.tsv", L.REPL_COLS), [])

    def test_node_swap_is_not_dimm_replacement(self):
        same = lambda d: {"slot": d[1], "bank": d[7], "sn": d[4]}  # noqa: E731
        prev = [same(d) for d in goo_dimms()]
        whole = [dict(d, sn="N" + d["sn"]) for d in prev]
        self.assertEqual(R.dmidecode_swaps(GOO, whole, prev, "2026-11-25", lambda s: bool(s)), [])
        one = [dict(d, sn="NEW") if i == 3 else d for i, d in enumerate(prev)]
        self.assertEqual(len(R.dmidecode_swaps(GOO, one, prev, "2026-11-25", lambda s: bool(s))), 1)

    def test_two_days(self):
        # day 1: GOOXI storm on one DIMM (P0 CHANNEL B DIMM 0) + 30 Pre-Init CE; H3C UE; XFUSION nothing in SEL
        sel1, raw1 = [], []
        for i in range(60):
            sid = "%x" % (i + 1)
            sel1.append([GOO, sid, "11/26/2026", "10:%02d:00" % (i % 60), "Memory #0xd3", "Correctable ECC", "Asserted"])
            raw1.append([GOO, "%04x" % (i + 1), "d3", "a01000"])
        for i in range(30):
            sel1.append([GOO, "%x" % (200 + i), "Pre-Init", "00000%05d" % i, "Memory #0xd3", "Correctable ECC", "Asserted"])
        sel1.append([H3C, "10", "11/26/2026", "03:00:00", "Memory CPU1_DIMM_A0", "Uncorrectable ECC", "Asserted"])
        h3c_dimms = [[H3C, "CPU1_DIMM_A0", "16 GB", "Hynix", "H1", "HMA", "3200 MT/s", "", "2933 MT/s", "2"],
                     [H3C, "CPU1_DIMM_B0", "32 GB", "Hynix", "H2", "HMB", "3200 MT/s", "", "3200 MT/s", "2"]]
        xf_dimms = [[XF, "DIMM000", "64 GB", "Samsung", "S1", "M3", "4800 MT/s", "", "4800 MT/s", "2"],
                    [XF, "DIMM120", "64 GB", "Samsung", "177C84C1", "M3", "4800 MT/s", "", "4800 MT/s", "2"]]
        d1 = write_day(self.root, "2026-11-26", sel1, raw1, goo_dimms() + h3c_dimms + xf_dimms,
                       selinfo={GOO: ("1364", "11/20/2026 10:00:00")})
        rep1 = self.run_report(d1)
        mem = {m["ip"]: m for m in rep1["memory"]}
        g = mem[GOO]
        self.assertEqual(rep1["rule_version"], "node-hw-rules-v2.4")
        self.assertEqual(g["ce_7d"], 60)                       # Pre-Init records are not in windows
        self.assertEqual(g["time_invalid"], 30)
        self.assertIn("mem_o4_bmc_time_invalid", g["observability"]["codes"])
        self.assertIn("mem_o1_sel_full", g["observability"]["codes"])
        storm = [e for e in g["history"]["dimm_issues"] if e["sn"] == "G0B0"]
        self.assertEqual(len(storm), 1)                        # R-1: one row per SN
        self.assertEqual(storm[0]["ce_total"], 60)
        self.assertIn("mem_h4_ce_storm", storm[0]["hits"])     # 60 CE within 24 h
        self.assertEqual(mem[H3C]["level"], "clear")         # R-3: H3C UE parsed
        self.assertIn("mem_h1_ue", mem[H3C]["history"]["hits"])
        self.assertEqual(mem[H3C]["observability"]["level"], "full")
        self.assertIn("mem_s4_config", [p["code"] for p in mem[H3C]["presence"]])        # mixed sizes + below rated speed
        self.assertEqual(mem[XF]["observability"]["level"], "full")  # SEL capability does not determine SSH access
        self.assertIn("mem_o2_platform_no_ce", mem[XF]["observability"]["codes"])
        n1 = len(L._read("mem_events.tsv", L.MEM_COLS))
        self.assertEqual(n1, 91)
        self.run_report(d1)                                    # idempotent re-run
        self.assertEqual(len(L._read("mem_events.tsv", L.MEM_COLS)), n1)

        # day 2: GOOXI SEL cleared externally (entries 1364 -> 40), DIMM P0 CHANNEL C DIMM 0 swapped by ops (ce_storm),
        # XFUSION Redfish: vendor UE on 177C84C1 + MemoryReplaced, MSB3-style unhealthy DIMM S1
        sel2 = [[GOO, "%x" % (i + 1), "11/27/2026", "00:%02d:00" % i, "Memory #0xd3", "Correctable ECC", "Asserted"] for i in range(5)]
        raw2 = [[GOO, "%04x" % (i + 1), "d3", "a02100"] for i in range(5)]     # P1 CHANNEL C DIMM 0
        rf = [{"host_ip": XF, "bmc": "10.200.0.3", "platform": "xfusion", "status": "ok",
               "dimms": [{"loc": "DIMM000", "sn": "S1", "health": "Warning", "state": "Enabled"},
                         {"loc": "DIMM120", "sn": "177C84C1", "health": "OK", "state": "Enabled"}],
               "events": [{"created": "2026-11-26T11:50:12+00:00", "kind": "ue", "slot": "DIMM120", "sn": "177C84C1",
                           "message_id": "iBMCEvents.19.11.MemoryUncorrectableErr", "message": "DIMM120 triggered an uncorrectable error"},
                          {"created": "2026-11-27T00:10:00+00:00", "kind": "replaced", "slot": "DIMM000", "old_sn": "S0", "new_sn": "S1",
                           "message_id": "iBMCEvents.19.11.MemoryReplaced", "message": "DIMM000 is replaced"}]},
              {"host_ip": H3C, "bmc": "x", "platform": "h3c", "status": "auth_failed", "dimms": [], "events": []}]
        with open(os.path.join(self.led, "dimm_replacements.ops.tsv"), "w") as f:
            f.write("ip\tslot\told_sn\tnew_sn\tdate\treason\tbasis\tsn_match\tsource\tnote\n")
            f.write("%s\tDIMM 0 / P0 CHANNEL C\tG0C0\t\t2026-11-27\tce_storm\tatlas_page\tyes\tops\t\n" % GOO)
        d2 = write_day(self.root, "2026-11-27", sel2, raw2, goo_dimms(("G0C0", "NEWSN")) + h3c_dimms[:1] + xf_dimms,
                       selinfo={GOO: ("40", "11/26/2026 16:20:00")}, redfish=rf)
        rep2 = self.run_report(d2)
        mem = {m["ip"]: m for m in rep2["memory"]}
        g = mem[GOO]
        self.assertIn("mem_o6_sel_cleared", g["observability"]["codes"])
        clears = L._read("sel_clear_events.tsv", L.CLEAR_COLS)
        self.assertEqual([(c["ip"], c["by"], c["source"]) for c in clears], [(GOO, "external", "selinfo")])
        self.assertEqual(g["ce_7d"], 65)                        # ledger keeps day-1 CE after the clear
        repl = L._read("dimm_replacements.tsv", L.REPL_COLS)
        goo_r = [r for r in repl if r["ip"] == GOO]
        self.assertEqual(len(goo_r), 1)
        self.assertEqual((goo_r[0]["source"], goo_r[0]["new_sn"], goo_r[0]["reason"]), ("ops+dmidecode", "NEWSN", "ce_storm"))
        self.assertTrue(any(r["source"] == "ibmc" and r["old_sn"] == "S0" for r in repl))
        x = mem[XF]
        self.assertIn("mem_h1_ue", x["history"]["hits"])                   # vendor-log UE (MEM-H1)
        self.assertEqual(x["vendor_ue_30d"], 1)
        self.assertEqual((x["level"], x["hits"]), ("warning", ["mem_h15_bmc_health"]))
        self.assertEqual([e["sn"] for e in x["dimm_issues"]], ["S1"])
        self.assertEqual([e["sn"] for e in x["history"]["dimm_issues"]], ["177C84C1"])
        self.assertIn("mem_h15_bmc_health", x["hits"])           # Redfish Health != OK
        h = mem[H3C]
        self.assertIn("mem_s1_dimm_missing", h["hits"])           # one DIMM gone vs day 1
        self.assertNotIn("mem_o7_redfish_unreadable", h["observability"]["codes"])  # H3C does not depend on Redfish
        rs = rep2["summary"]["memory"]["replacements"]
        self.assertEqual(rs["atlas_page"], 1)
        self.assertEqual(rs["censored_ce_storm"], 1)
        self.assertTrue(os.path.exists(os.path.join(d2, "mem-report.md")))
        self.assertTrue(os.path.exists(os.path.join(d2, "mem_state.tsv")))
        kinds = {e["kind"] for e in rep2["events"] if e["type"] == "memory"}
        self.assertTrue({"replaced", "sel_clear", "ue"} <= kinds, kinds)

    def test_edac_controller_totals(self):
        def parse(lines):
            return memory_readings("##EDAC\n" + lines + "##MEM\n")["edac_mc"]

        mc = "#mc mc0\tIMC\tce=7\tue=2\n"
        self.assertEqual(parse("rank0\tce=7\tue=2\n" + mc + "#mc mc1\t\tce=1\tue=0\n"),
                         {"controllers": 2, "ce": 8, "ue": 2})
        for lines in ("", "rank0\tce=0\tue=0\n", mc + mc, mc + "#mc mc1\tIMC\tce=0\tue=\n"):
            self.assertIsNone(parse(lines))
        self.assertIsNone(memory_readings("##EDAC\n" + mc)["edac_mc"])

    def test_moved_dimm_with_zero_edac_and_recent_sel_ue(self):
        def inventory(serials):
            return [[H3C, slot, "32 GB", "Samsung", sn, "M3", "2666 MT/s"] for slot, sn in zip(
                ["Processor2 Ch5 DIMM B5", "Processor1 Ch2 DIMM A2", "Processor1 Ch5 DIMM A5"], serials)]

        def events(start, date, loc, kind, count):
            return [[H3C, str(i), date, "12:00:00", "Memory " + loc, kind, "Asserted"]
                    for i in range(start, start + count)]

        old = events(1, "11/05/2026", "CPU2_DIMM_B5", "Memory Device Disabled", 4)
        self.run_report(write_day(self.root, "2026-12-04", old, [], inventory(["S1", "S2", "S3"])))
        sel = (old + events(5, "12/05/2026", "CPU1_DIMM_A5", "Uncorrectable ECC", 2)
               + events(7, "12/06/2026", "CPU1_DIMM_A2", "Uncorrectable ECC", 6)
               + events(13, "12/06/2026", "CPU1_DIMM_A2", "Memory Device Disabled", 4))
        gap = self.run_report(write_day(self.root, "2026-12-07", sel, [], []))
        missing = next(x for x in gap["memory"] if x["ip"] == H3C)
        self.assertEqual((missing["level"], missing["disabled_now"]), ("clear", 0))
        self.assertIn("mem_o8_inventory_unverified", missing["observability"]["codes"])
        mc = "##EDAC\n" + "".join("#mc mc%d\tIMC\tce=0\tue=0\n" % i for i in range(4)) + "##MEM\n"
        day = write_day(self.root, "2026-12-14", sel, [], inventory(["S2", "S1", "S3"]), nodes_extra=mc)
        report = self.run_report(day)
        m = next(x for x in report["memory"] if x["ip"] == H3C)
        summary = report["summary"]["memory"]
        self.assertEqual((summary["history_nodes"], summary["by_rule"], summary["quality"]["node_warnings"]), (1, {}, 0))
        self.assertEqual((m["hits"], m["dimm_issues"], m["locs"]), ([], [], []))
        self.assertEqual(m["edac_mc"], {"controllers": 4, "ce": 0, "ue": 0})
        self.assertEqual((m["level"], m["ue_30d"], m["ue_last"]), ("clear", 8, "2026-12-06"))
        self.assertEqual(set(m["history"]["hits"]), {"mem_h1_ue", "mem_h16_disabled_recovered"})
        row = next(x for x in m["history"]["dimm_issues"] if x["sn"] == "S1")
        self.assertEqual((row["dmi_slot"], row["slot"]), ("Processor1 Ch2 DIMM A2", "CPU1_DIMM_A2"))
        self.assertEqual(row["event_slots"], ["CPU1_DIMM_A2", "CPU2_DIMM_B5"])
        self.assertEqual(row["ue_slots_30d"], {"CPU1_DIMM_A2": 6})
        self.assertEqual((row["disabled_state"], row["disabled_30d"]), ("recovered", 4))
        self.assertEqual([d["slots"] for d in row["disabled_days"]], [["CPU2_DIMM_B5"], ["CPU1_DIMM_A2"]])
        listing = subprocess.check_output([sys.executable, os.path.join(HERE, "node_hw_swaplist.py"), H3C, "--root", self.root], text=True)
        self.assertEqual(len(listing.splitlines()), 2)  # no historical entries on swap list
        # Another move must not rewrite the event slot or its count.
        rep = self.run_report(write_day(self.root, "2026-12-15", sel, [], inventory(["S1", "S2", "S3"])))
        m = next(x for x in rep["memory"] if x["ip"] == H3C)
        row = next(x for x in m["history"]["dimm_issues"] if x["sn"] == "S1")
        self.assertEqual((row["dmi_slot"], row["ue_slots_30d"]), ("Processor2 Ch5 DIMM B5", {"CPU1_DIMM_A2": 6}))
        self.assertIsNone(m["edac_mc"])

    def test_redfish_requires_fresh_health(self):
        import datetime as dt
        ref = dt.datetime.fromisoformat("2026-12-14T15:17:00+08:00")
        for value in (None, "", "2026-12-14T01:00:00+08:00", "2026-12-14T15:18:00+08:00"):
            self.assertFalse(R.fresh_redfish({"sampled_at": value}, ref))
        self.assertTrue(R.fresh_redfish({"sampled_at": "2026-12-14T15:00:00+08:00"}, ref))
        rf = [{"host_ip": XF, "status": "ok", "dimms": [{"loc": "DIMM0", "sn": "S1", "health": "Critical"}]}]
        day = write_day(self.root, "2026-12-14", [], [], goo_dimms(), redfish=rf)
        os.utime(os.path.join(day, "nodes.tsv"), (ref.timestamp(), ref.timestamp()))
        m = next(x for x in self.run_report(day)["memory"] if x["ip"] == XF)
        self.assertEqual((m["hits"], m["level"], m["dimm_issues"]), ([], "clear", []))
        self.assertEqual(m["history"]["redfish"][0]["health"], "Critical")
        self.assertIn("mem_o7_redfish_unreadable", m["observability"]["codes"])

    def test_sensor_peak_is_not_current_state(self):
        def sample(value, name="DIMM1"):
            return {"metric": {"host_ip": H3C, "id": "1", "name": name}, "value": [0, value]}
        for peak, latest, expected in [([sample(2)], [sample(0)], []), ([sample(2)], [], []),
                                       ([sample(2)], [sample(1)], ["DIMM1"]),
                                       ([sample(2), sample(1, "DIMM2")], [sample(2)], [])]:
            with patch.object(R, "vm_query", side_effect=[peak, latest]) as query:
                self.assertEqual(R.bmc_dimm_sensors(None)[0].get(H3C, []), expected)
                self.assertIn("last_over_time", query.call_args.args[0])

    def test_bad_pages_require_current_state_even_with_nonzero_logs_and_counters(self):
        day = write_day(self.root, "2026-12-14", [], [], goo_dimms(),
                        nodes_extra="##EDAC\n#mc mc0\tIMC\tce=7\tue=1\n##MEM\n",
                        kern=[[GOO, "Dec 13", k, "1"] for k in ("edac_err", "mce_err", "mem_offline")])
        def node():
            return next(m for m in self.run_report(day)["memory"] if m["ip"] == GOO)
        m = node()
        self.assertEqual(m["hits"], [])
        self.assertTrue({"kernel_page_offline", "mem_h9_edac", "edac_mc_cumulative"} <= set(m["history"]["hits"]))
        path = os.path.join(day, "nodes", GOO + ".txt.gz")
        with gzip.open(path, "rt") as f:
            content = f.read()
        with gzip.open(path, "wt") as f:
            f.write(content.replace("HardwareCorrupted:  0", "HardwareCorrupted:  4"))
        report = self.run_report(day)
        m = next(x for x in report["memory"] if x["ip"] == GOO)
        self.assertFalse(report["summary"]["memory"]["quality"]["comparable"])
        self.assertEqual(report["summary"]["memory"]["quality"]["new_node_warnings"], 0)
        self.assertEqual((m["level"], m["hits"]), ("clear", []))
        self.assertIn("isolated_pages", m["history"]["hits"])
        self.assertIn("kernel_page_offline", m["history"]["hits"])
        for ue, kb, expected in [(1, 4, []), (2, 4, ["mem_h17_edac_ue"]), (1, 8, ["mem_h3_bad_page"])]:
            pair = ("##EDACBASE\n#mc mc0\tIMC\tce=6\tue=1\nHardwareCorrupted: 4 kB\n"
                    "##EDAC\n#mc mc0\tIMC\tce=7\tue=%d\n##MEM\nHardwareCorrupted: %d kB\n" % (ue, kb))
            with gzip.open(path, "wt") as f:
                f.write("##META\nhostname=goo\n" + pair + "##END\n")
            m = node()
            self.assertEqual(m["hits"], expected + ["mem_h18_ce_growth"])
            self.assertEqual(m["level"], "critical" if expected else "attention")

    def test_edac_pair_identity_and_reset(self):
        def pair(first, last):
            return memory_readings("##EDACBASE\n" + first + "##EDAC\n" + last + "##MEM\n")
        for kind in ("rank", "dimm"):
            row = "#entry mc0/%s0\tce=3\tue=1\n" % kind
            both = row + "#mc mc0\tIMC\tce=3\tue=1\n"
            m = pair(both, both.replace("ue=1", "ue=2"))
            self.assertEqual(m["edac_entries"][kind], {"entries": 1, "ce": 3, "ue": 2})
            self.assertEqual(m["session_delta"], {"ce": 0, "ue": 1})
            for new in ("", row + row, row.replace("ue=1", "ue="), row.replace("mc0", "mc1"),
                        row.replace("ce=3", "ce=0").replace("ue=1", "ue=2")):
                self.assertEqual(pair(row, new)["session_delta"], {})

    def test_shell_edac_output_and_report_across_days(self):
        # Run the real read-only function against a temporary sysfs tree.
        with open(os.path.join(HERE, "node_hw_daily_collect.sh")) as f:
            script = f.read()
        function = script[script.index("read_edac() {"):script.index('echo "##EDACBASE"')]
        function = function.replace("/sys/devices/system/edac/mc", '"$1"')
        mc = os.path.join(self.tmp, "mc0")
        os.makedirs(os.path.join(mc, "rank0"))
        os.makedirs(os.path.join(mc, "dimm0"))

        def sample(day, epoch, age, ce, ue=0, bad_kb=0):
            for name, value in (("mc_name", "IMC"), ("ce_count", ce), ("ue_count", ue),
                                ("dimm0/dimm_ce_count", 0), ("dimm0/dimm_ue_count", 0),
                                ("rank0/dimm_ce_count", ce), ("rank0/dimm_ue_count", 0)):
                with open(os.path.join(mc, name), "w") as f:
                    f.write(str(value) + "\n")
            block = subprocess.check_output(["bash", "-c", function + "read_edac \"$1\"", "bash", self.tmp], text=True)
            folder = write_day(self.root, day, [], [], [])
            with gzip.open(os.path.join(folder, "nodes", GOO + ".txt.gz"), "wt") as f:
                f.write("##META\nnode_time=%d\nuptime_s=%d.13\n##EDACBASE\n%sHardwareCorrupted: %d kB\n"
                        "##EDAC\n%s##MEM\nHardwareCorrupted: %d kB\n" % (epoch, age, block, bad_kb, block, bad_kb))
            return self.run_report(folder)

        sample("2026-12-14", 100000, 5000, 3)
        report = sample("2026-12-15", 186400, 91400, 4)
        m = next(m for m in report["memory"] if m["ip"] == GOO)
        self.assertEqual(m["edac_entries"]["rank"]["ce"], 4)
        self.assertEqual(m["edac_entries"]["dimm"]["ce"], 0)
        self.assertEqual(m["interval_delta"], {"ce": 1})
        self.assertEqual(m["hits"], ["mem_h18_ce_growth"])
        self.assertEqual(report["summary"]["memory"]["by_level"]["attention"], 1)
        self.assertNotIn("review", m)
        report = sample("2026-12-16", 272800, 177800, 5, ue=1, bad_kb=4)
        m = next(m for m in report["memory"] if m["ip"] == GOO)
        self.assertEqual(m["level"], "critical")
        self.assertEqual(set(m["hits"]), {"mem_h18_ce_growth", "mem_h20_ue_growth", "mem_h21_page_growth"})
        self.assertEqual(report["summary"]["memory"]["by_level"], {"critical": 1, "warning": 0, "attention": 0, "clear": 2})

    def test_interval_requires_same_boot(self):
        def sample(epoch, age, n):
            return ("##META\nnode_time=%d\nuptime_s=%d.67\n##EDAC\n#mc mc0\tIMC\tce=%d\tue=0\n"
                    "##MEM\nHardwareCorrupted: %d kB\n" % (epoch, age, n, n * 4))
        first = sample(100000, 5000, 3)
        self.assertEqual(interval_changes(first, sample(186400, 91400, 4)), {"ce": 1, "bad_kb": 4})
        self.assertEqual(interval_changes(first, sample(186400, 500, 4)), {})
        self.assertEqual(interval_changes(first, sample(186400, 91400, 0)), {})

    def test_repeated_sel_with_edac_ce_needs_recent_valid_records(self):
        rows = [[GOO, str(i), "12/15/2026", "00:1%d:00" % i, "Memory #0xd3", "Correctable ECC", "Asserted"] for i in (1, 2)]
        rows += [[GOO, "3", "Pre-Init", "000003", "Memory #0xd3", "Correctable ECC", "Asserted"],
                 [GOO, "4", "12/01/2026", "01:15:00", "Memory #0xd3", "Correctable ECC", "Asserted"]]
        def run(day, ce):
            path = write_day(self.root, day, rows, [], goo_dimms(),
                             nodes_extra="##EDAC\n#mc mc0\tIMC\tce=%d\tue=0\n##MEM\n" % ce)
            return next(m for m in self.run_report(path)["memory"] if m["ip"] == GOO)
        self.assertEqual(run("2026-12-15", 0)["level"], "clear")
        m = run("2026-12-15", 5)
        self.assertEqual((m["level"], m["fresh_sel_ce"]), ("warning", 2))
        self.assertIn("mem_h19_sel_ce_repeat", m["hits"])
        self.assertEqual(run("2026-12-16", 5)["level"], "clear")

    def test_ssh_access_independent_of_sources(self):
        day = write_day(self.root, "2026-12-15", [], [], [])
        with open(os.path.join(day, "status.tsv"), "w") as f:
            f.write("ip\tkind\tssh_rc\tstatus\tflags\n")
            f.write("%s\tgpu_node\t124\tpartial_timeout\tstopped_in:selraw\n" % GOO)
            f.write("%s\tcpu_node\t255\tssh_unreachable\t\n" % H3C)
            f.write("%s\tcpu_node\t124\tpartial_timeout\tstopped_in:meta\n" % XF)
        with gzip.open(os.path.join(day, "nodes", GOO + ".txt.gz"), "wt") as f:
            f.write("##META\nhostname=goo\n##SELRAW\n")
        rep = self.run_report(day)
        self.assertEqual(rep["summary"]["memory"]["observability"], {"full": 1, "limited": 1, "blind": 1})
        self.assertEqual([m["ip"] for m in rep["memory"] if m["observability"]["level"] == "full"], [GOO])

    def test_disabled_dimm_back_is_history_not_critical(self):
        # A DIMM disabled during bring-up is now present. Keep the event in history.
        xf = [[XF, "DIMM000", "64 GB", "Samsung", "S1", "M3", "4800 MT/s", "", "4800 MT/s", "2"],
              [XF, "DIMM120", "64 GB", "Samsung", "S2", "M3", "4800 MT/s", "", "4800 MT/s", "2"]]
        sel = [[XF, "%x" % i, "11/24/2026", "16:27:21", "Memory DIMM120", "Memory Device Disabled", "Asserted"] for i in (1, 2, 3)]
        rep = self.run_report(write_day(self.root, "2026-11-26", sel, [], goo_dimms() + xf))
        x = {m["ip"]: m for m in rep["memory"]}[XF]
        self.assertNotIn("mem_h2_disabled", x["hits"])
        self.assertIn("mem_h16_disabled_recovered", x["history"]["hits"])
        self.assertEqual((x["disabled_now"], x["disabled_hist"], x["level"]), (0, 1, "clear"))
        row = [e for e in x["history"]["dimm_issues"] if e.get("disabled_state")][0]
        self.assertEqual((row["disabled_state"], row["disabled_days"]), ("recovered", [{"date": "2026-11-24", "n": 3, "slots": ["DIMM120"]}]))
        # next day the slot is gone from dmidecode -> still out -> critical
        rep = self.run_report(write_day(self.root, "2026-11-27", sel, [], goo_dimms() + xf[:1]))
        x = {m["ip"]: m for m in rep["memory"]}[XF]
        self.assertIn("mem_h2_disabled", x["hits"])
        self.assertEqual((x["disabled_now"], x["level"]), (1, "critical"))


if __name__ == "__main__":
    unittest.main()

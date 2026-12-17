package health

import (
	"testing"
	"time"

	"atlas/pkg/api"
	"atlas/pkg/storage"
)

func latestEvent(t *testing.T, db *storage.DB, episode string) api.GPUFaultEvent {
	t.Helper()
	var event api.GPUFaultEvent
	if err := db.Where("episode_key = ?", episode).Order("id DESC").First(&event).Error; err != nil {
		t.Fatal(err)
	}
	return event
}

func TestPCIeWidthEventStaysOpenUntilLinkIsFullWidth(t *testing.T) {
	db, err := storage.InitDB(t.TempDir() + "/atlas.db")
	if err != nil {
		t.Fatal(err)
	}
	asset := api.GPUAsset{ID: 1, CurrentUUID: "GPU-P", NodeIP: "192.0.2.16", GPUIndex: 1, ModelName: "NVIDIA H100 80GB HBM3"}
	t0 := time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)
	step := func(i int, metrics api.FloatMap) api.GPUFaultEvent {
		t.Helper()
		result := evaluateRules(metrics, asset.ModelName, "A")
		if err := reconcileFaultEvents(db.DB, asset, api.GPUHealthScore{ID: uint(i)}, result.hits, metrics, "A", t0.Add(time.Duration(i)*10*time.Minute), "gpu-health-v1.8.0"); err != nil {
			t.Fatal(err)
		}
		return latestEvent(t, db, "GPU-P:pcie_link_width_degraded")
	}

	if e := step(1, api.FloatMap{"pcie_link_width_current": 8, "pcie_link_width_max": 16, "gpu_util_avg_15m": 92.3}); e.State != "open" {
		t.Fatalf("degraded link under load must open: %+v", e)
	}
	// Job ends: rule no longer matches (util gate) but the link is still x8.
	if e := step(2, api.FloatMap{"pcie_link_width_current": 8, "pcie_link_width_max": 16, "gpu_util_avg_15m": 0}); e.State != "open" {
		t.Fatalf("idle GPU with x8 link must stay open: %+v", e)
	}
	// Width series missing while other metrics present: unknown is not recovered.
	if e := step(3, api.FloatMap{"gpu_util_avg_15m": 0}); e.State != "open" {
		t.Fatalf("missing width metrics must not recover: %+v", e)
	}
	e := step(4, api.FloatMap{"pcie_link_width_current": 16, "pcie_link_width_max": 16, "gpu_util_avg_15m": 0})
	if e.State != "recovered" || e.RecoveryRuleVersion != "gpu-health-v1.8.0" {
		t.Fatalf("full-width link must recover with verified version: %+v", e)
	}
	// A verified recovery is not reopened by an idle narrow link (no new alarm without load).
	if e := step(5, api.FloatMap{"pcie_link_width_current": 8, "pcie_link_width_max": 16, "gpu_util_avg_15m": 0}); e.State != "recovered" {
		t.Fatalf("verified recovery must not be reopened by repair: %+v", e)
	}
}

func TestUncorrectedECCEventNeedsVolatileClearAndQuietAggregate(t *testing.T) {
	db, err := storage.InitDB(t.TempDir() + "/atlas.db")
	if err != nil {
		t.Fatal(err)
	}
	asset := api.GPUAsset{ID: 2, CurrentUUID: "GPU-E", NodeIP: "192.0.2.17", GPUIndex: 2, ModelName: "NVIDIA H100 80GB HBM3"}
	t0 := time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)
	step := func(i int, metrics api.FloatMap) api.GPUFaultEvent {
		t.Helper()
		result := evaluateRules(metrics, asset.ModelName, "A")
		if err := reconcileFaultEvents(db.DB, asset, api.GPUHealthScore{ID: uint(i)}, result.hits, metrics, "A", t0.Add(time.Duration(i)*time.Hour), "gpu-health-v1.8.0"); err != nil {
			t.Fatal(err)
		}
		return latestEvent(t, db, "GPU-E:recent_uncorrected_ecc")
	}
	if e := step(1, api.FloatMap{"uncorrected_ecc_volatile": 2, "uncorrected_ecc_delta_24h": 2}); e.State != "open" {
		t.Fatalf("new uncorrected ECC must open: %+v", e)
	}
	// Volatile series dropped, 24h delta lapsed: rule stops matching, still unknown.
	if e := step(30, api.FloatMap{"uncorrected_ecc_delta_24h": 0}); e.State != "open" {
		t.Fatalf("lapsed 24h window without volatile evidence must stay open: %+v", e)
	}
	// Volatile counter still non-zero (no reset yet) but delta lapsed.
	if e := step(31, api.FloatMap{"uncorrected_ecc_volatile": 2, "uncorrected_ecc_delta_24h": 0}); e.State != "open" {
		t.Fatalf("volatile>0 must stay open: %+v", e)
	}
	// GPU reset clears volatile, aggregate flat for 24h.
	if e := step(32, api.FloatMap{"uncorrected_ecc_volatile": 0, "uncorrected_ecc_delta_24h": 0}); e.State != "recovered" {
		t.Fatalf("reset GPU with quiet aggregate must recover: %+v", e)
	}
	var count int64
	db.Model(&api.GPUFaultEvent{}).Where("episode_key = ?", "GPU-E:recent_uncorrected_ecc").Count(&count)
	if count != 1 {
		t.Fatalf("held event must not flap into new records, got %d", count)
	}
}

func TestLegacyRecoveredPCIeEventIsReopenedWhenStillDegraded(t *testing.T) {
	db, err := storage.InitDB(t.TempDir() + "/atlas.db")
	if err != nil {
		t.Fatal(err)
	}
	asset := api.GPUAsset{ID: 3, CurrentUUID: "GPU-L", NodeIP: "192.0.2.16", GPUIndex: 1, ModelName: "NVIDIA H100"}
	t0 := time.Date(2026, 11, 30, 8, 0, 0, 0, time.UTC)
	recoveredAt := t0.Add(time.Hour)
	legacy := api.GPUFaultEvent{EpisodeKey: "GPU-L:pcie_link_width_degraded", Source: healthRuleEventSource, State: "recovered", RecoveredAt: &recoveredAt,
		GPUAssetID: 3, GPUUUID: "GPU-L", NodeIP: asset.NodeIP, GPUIndex: 1, RuleCode: "pcie_link_width_degraded", Severity: "warning",
		RuleVersion: "gpu-health-v1.7.0", FirstObservedAt: t0, LastObservedAt: t0, OccurrenceCount: 1}
	healthy := legacy
	healthy.EpisodeKey, healthy.GPUUUID = "GPU-H:pcie_link_width_degraded", "GPU-H"
	if err := db.Create(&legacy).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&healthy).Error; err != nil {
		t.Fatal(err)
	}
	narrow := api.FloatMap{"pcie_link_width_current": 8, "pcie_link_width_max": 16, "gpu_util_avg_15m": 5}
	if err := reconcileFaultEvents(db.DB, asset, api.GPUHealthScore{ID: 9}, nil, narrow, "A", t0.Add(24*time.Hour), "gpu-health-v1.8.0"); err != nil {
		t.Fatal(err)
	}
	if e := latestEvent(t, db, "GPU-L:pcie_link_width_degraded"); e.State != "open" || e.RecoveredAt != nil {
		t.Fatalf("legacy recovery of a still-x8 link must reopen: %+v", e)
	}
	other := api.GPUAsset{ID: 4, CurrentUUID: "GPU-H", NodeIP: asset.NodeIP, GPUIndex: 2, ModelName: "NVIDIA H100"}
	full := api.FloatMap{"pcie_link_width_current": 16, "pcie_link_width_max": 16, "gpu_util_avg_15m": 5}
	if err := reconcileFaultEvents(db.DB, other, api.GPUHealthScore{ID: 10}, nil, full, "A", t0.Add(24*time.Hour), "gpu-health-v1.8.0"); err != nil {
		t.Fatal(err)
	}
	if e := latestEvent(t, db, "GPU-H:pcie_link_width_degraded"); e.State != "recovered" {
		t.Fatalf("legacy recovery of a full-width link must stay recovered: %+v", e)
	}
}

func TestMissingMetricDoesNotRecoverConditionRule(t *testing.T) {
	db, err := storage.InitDB(t.TempDir() + "/atlas.db")
	if err != nil {
		t.Fatal(err)
	}
	asset := api.GPUAsset{ID: 5, CurrentUUID: "GPU-R", NodeIP: "192.0.2.19", GPUIndex: 0, ModelName: "NVIDIA H100"}
	t0 := time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)
	hit := ruleHit{code: "gpu_reset_required", domain: "stability", severity: "critical", deduction: 40, value: 1, threshold: "> 0", evidence: "reset required"}
	if err := reconcileFaultEvents(db.DB, asset, api.GPUHealthScore{ID: 1}, []ruleHit{hit}, api.FloatMap{"gpu_reset_required": 1}, "A", t0, "gpu-health-v1.8.0"); err != nil {
		t.Fatal(err)
	}
	if err := reconcileFaultEvents(db.DB, asset, api.GPUHealthScore{ID: 2}, nil, api.FloatMap{"gpu_temp": 40}, "A", t0.Add(10*time.Minute), "gpu-health-v1.8.0"); err != nil {
		t.Fatal(err)
	}
	if e := latestEvent(t, db, "GPU-R:gpu_reset_required"); e.State != "open" {
		t.Fatalf("missing gpu_reset_required series must not recover: %+v", e)
	}
	if err := reconcileFaultEvents(db.DB, asset, api.GPUHealthScore{ID: 3}, nil, api.FloatMap{"gpu_reset_required": 0}, "A", t0.Add(20*time.Minute), "gpu-health-v1.8.0"); err != nil {
		t.Fatal(err)
	}
	if e := latestEvent(t, db, "GPU-R:gpu_reset_required"); e.State != "recovered" {
		t.Fatalf("observed 0 must recover: %+v", e)
	}
}

func TestHeldOpenEventsKeepLoweringScore(t *testing.T) {
	db, err := storage.InitDB(t.TempDir() + "/atlas.db")
	if err != nil {
		t.Fatal(err)
	}
	asset := api.GPUAsset{ID: 6, CurrentUUID: "GPU-S", NodeIP: "192.0.2.16", GPUIndex: 1, ModelName: "NVIDIA H100"}
	t0 := time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)
	run := func(i int, metrics api.FloatMap) scoreResult {
		t.Helper()
		result := evaluateRules(metrics, asset.ModelName, "A")
		held, err := heldFaultHits(db.DB, asset, result.hits, metrics, "A")
		if err != nil {
			t.Fatal(err)
		}
		applyHeldHits(&result, held)
		if err := reconcileFaultEvents(db.DB, asset, api.GPUHealthScore{ID: uint(i)}, result.hits, metrics, "A", t0.Add(time.Duration(i)*10*time.Minute), "gpu-health-v1.8.1"); err != nil {
			t.Fatal(err)
		}
		return result
	}
	r := run(1, api.FloatMap{"pcie_link_width_current": 8, "pcie_link_width_max": 16, "gpu_util_avg_15m": 92.3, "uncorrected_ecc_volatile": 1, "uncorrected_ecc_delta_24h": 1})
	if *r.score != 55 || r.level != "critical" {
		t.Fatalf("live hits: score=%d level=%s", *r.score, r.level)
	}
	// Idle, 24h later: PCIe rule no longer matches (util gate), link still x8;
	// ECC still matches live via volatile > 0.
	r = run(2, api.FloatMap{"pcie_link_width_current": 8, "pcie_link_width_max": 16, "gpu_util_avg_15m": 0, "uncorrected_ecc_volatile": 1, "uncorrected_ecc_delta_24h": 0})
	if len(r.hits) != 1 || r.hits[0].code != "recent_uncorrected_ecc" {
		t.Fatalf("held PCIe fault must not be recorded as a live rule hit: %+v", r.hits)
	}
	if *r.score != 55 || r.level != "critical" || r.link != 85 || r.memory != 70 {
		t.Fatalf("held faults must keep score/level: score=%d level=%s link=%d memory=%d evidence=%v", *r.score, r.level, r.link, r.memory, r.evidence)
	}
	// ECC series dropped from the exporter: both held.
	r = run(3, api.FloatMap{"pcie_link_width_current": 8, "pcie_link_width_max": 16, "gpu_util_avg_15m": 0})
	if len(r.hits) != 0 || *r.score != 55 || r.level != "critical" {
		t.Fatalf("both faults held: hits=%+v score=%d level=%s", r.hits, *r.score, r.level)
	}
	// Reset + link retrained: both verified recovered, score back to 100.
	r = run(4, api.FloatMap{"pcie_link_width_current": 16, "pcie_link_width_max": 16, "gpu_util_avg_15m": 0, "uncorrected_ecc_volatile": 0, "uncorrected_ecc_delta_24h": 0})
	if *r.score != 100 || r.level != "healthy" {
		t.Fatalf("verified recovery must restore score: score=%d level=%s", *r.score, r.level)
	}
}

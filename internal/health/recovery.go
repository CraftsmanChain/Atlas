package health

import (
	"fmt"

	"atlas/internal/features"
	"atlas/pkg/api"
	"gorm.io/gorm"
)

// Recovery semantics (gpu-health-v1.8.0).
//
// Before v1.8 an open event was closed as soon as its rule stopped matching.
// That conflated "the trigger condition no longer holds" with "the fault is
// gone", which is wrong for two classes of rules:
//
//   - rules whose trigger carries a context gate: pcie_link_width_degraded only
//     fires at GPU util >= 80% (so idle link power states don't alarm), and the
//     event recovered as soon as the job ended although the link was still x8;
//   - rules whose trigger is a sliding window: recent_uncorrected_ecc fires on
//     aggregate_delta_24h > 0, so the event recovered 24h later (or whenever the
//     delta flapped to 0) although the volatile counter was still non-zero.
//
// In addition, metrics read via value() default to 0 when missing, so a GPU
// whose exporter dropped one series while the rest stayed observable
// (confidence A..C) had that series' events closed on no evidence.
//
// From v1.8 a rule match opens/updates an event as before, but an open event
// closes only when recoveryVerified says so. Anything else keeps it open.

// recoveryRequiredKeys lists the metrics that must be present (not merely
// defaulted to 0) before a no-longer-matching rule may close its event.
var recoveryRequiredKeys = map[string][]string{
	"row_remap_failure":                      {"row_remap_failure"},
	"uncorrectable_remapped_rows_growth":     {"uncorrectable_remapped_rows_delta_1h", "uncorrectable_remapped_rows_delta_24h"},
	"correctable_remapped_rows_rapid_growth": {"correctable_remapped_rows_delta_1h", "correctable_remapped_rows_delta_24h"},
	"correctable_remapped_rows_growth":       {"correctable_remapped_rows_delta_1h", "correctable_remapped_rows_delta_24h"},
	"gpu_reset_required":                     {"gpu_reset_required"},
	"gpu_temp_sustained_5m_critical":         {"gpu_temp_min_5m"},
	"gpu_temp_sustained_15m":                 {"gpu_temp_min_15m"},
	"memory_temp_critical":                   {"memory_temp_max_15m"},
	"memory_temp_high":                       {"memory_temp_max_15m"},
	"pcie_replay_spike":                      {"pcie_replay_increase_1h"},
	"pcie_replay_growth":                     {"pcie_replay_increase_1h"},
}

// recoveryVerified reports whether an open event of ruleCode, whose rule did
// not match in this evaluation, may be closed. The second return value is a
// short reason used in logs/tests when the event is held open.
func recoveryVerified(ruleCode string, metrics api.FloatMap, model string) (bool, string) {
	switch ruleCode {
	case "pcie_link_width_degraded":
		// The util gate only decides whether a narrow link is trustworthy enough
		// to open an alarm. Recovery needs the link back at full width.
		current, okCur := metrics["pcie_link_width_current"]
		maximum, okMax := metrics["pcie_link_width_max"]
		if !okCur || !okMax || maximum <= 0 {
			return false, "pcie link width unobservable"
		}
		if current < maximum {
			return false, fmt.Sprintf("pcie link width still %.0f/%.0f", current, maximum)
		}
		return true, ""
	case "high_load_low_sm_clock":
		// A low SM clock is only meaningful under load; an idle GPU says nothing
		// about whether the throttling is gone. Recover on a loaded GPU at a
		// normal clock.
		util, okUtil := metrics["gpu_util_avg_15m"]
		clock, okClock := metrics["sm_clock_avg_15m"]
		if !okUtil || !okClock || clock <= 0 {
			return false, "SM clock unobservable"
		}
		if util < 80 {
			return false, fmt.Sprintf("GPU util %.1f%% too low to confirm SM clock", util)
		}
		if clock < modelClockFloor(model) {
			return false, fmt.Sprintf("SM clock still %.0fMHz", clock)
		}
		return true, ""
	case "recent_uncorrected_ecc":
		// An uncorrected ECC error is cleared by a GPU reset / driver reload,
		// which zeroes the volatile counter. The 24h aggregate delta lapsing is
		// not a recovery. Both counters must be observed at 0.
		delta, okDelta := metrics["uncorrected_ecc_delta_24h"]
		if !okDelta {
			return false, "uncorrected ECC aggregate unobservable"
		}
		if delta > 0 {
			return false, fmt.Sprintf("uncorrected ECC aggregate_delta_24h=%.0f", delta)
		}
		volatile, okVol := metrics["uncorrected_ecc_volatile"]
		if !okVol {
			if expectsMetric(model, "uncorrected_ecc_volatile") {
				return false, "uncorrected ECC volatile counter unobservable"
			}
			// Models whose exporter never provides the volatile counter can
			// only be judged by the aggregate counter staying flat for 24h.
			return true, ""
		}
		if volatile > 0 {
			return false, fmt.Sprintf("uncorrected ECC volatile=%.0f (needs GPU reset)", volatile)
		}
		return true, ""
	}
	for _, key := range recoveryRequiredKeys[ruleCode] {
		if _, ok := metrics[key]; !ok {
			return false, key + " unobservable"
		}
	}
	return true, ""
}

// stillFaulty is the positive-evidence counterpart used to repair events that
// pre-v1.8 logic closed without verification: reopen only when the current
// metrics show the fault is still there (missing data never reopens).
func stillFaulty(ruleCode string, metrics api.FloatMap) bool {
	switch ruleCode {
	case "pcie_link_width_degraded":
		current, okCur := metrics["pcie_link_width_current"]
		maximum, okMax := metrics["pcie_link_width_max"]
		return okCur && okMax && current > 0 && maximum > 0 && current < maximum
	case "recent_uncorrected_ecc":
		return metrics["uncorrected_ecc_volatile"] > 0 || metrics["uncorrected_ecc_delta_24h"] > 0
	}
	return false
}

// latchingRules are the rules whose pre-v1.8 recoveries are re-checked.
var latchingRules = []string{"pcie_link_width_degraded", "recent_uncorrected_ecc"}

// ruleDeductions mirrors the deductions in evaluateRules, used to keep scoring
// events that are held open after their rule stopped matching.
var ruleDeductions = map[string]int{
	"row_remap_failure": 45, "uncorrectable_remapped_rows_growth": 30, "correctable_remapped_rows_rapid_growth": 12,
	"correctable_remapped_rows_growth": 8, "gpu_reset_required": 40, "recent_uncorrected_ecc": 30,
	"gpu_temp_sustained_5m_critical": 25, "gpu_temp_sustained_15m": 15, "memory_temp_critical": 20, "memory_temp_high": 8,
	"pcie_replay_spike": 20, "pcie_replay_growth": 8, "pcie_link_width_degraded": 15, "high_load_low_sm_clock": 15,
}

// heldFaultHits returns a pseudo hit for every open event that stays open in
// this evaluation although its rule did not match (recovery not verified).
// They lower the score and level exactly like a live hit, so a GPU with an
// unrecovered fault never shows 100 / healthy. They are not written as rule
// hits (those feed prediction features and mean "rule matched now").
// Legacy recoveries that are still faulty are reopened first.
func heldFaultHits(tx *gorm.DB, asset api.GPUAsset, hits []ruleHit, metrics api.FloatMap, confidence string) ([]ruleHit, error) {
	if confidence == "D" {
		return nil, nil
	}
	active := make(map[string]struct{}, len(hits))
	for _, hit := range hits {
		active[hit.code] = struct{}{}
	}
	load := func() ([]api.GPUFaultEvent, map[string]struct{}, error) {
		var events []api.GPUFaultEvent
		err := tx.Where("gpu_uuid = ? AND source = ? AND state = ?", asset.CurrentUUID, healthRuleEventSource, "open").Order("id ASC").Find(&events).Error
		open := make(map[string]struct{}, len(events))
		for _, event := range events {
			open[event.RuleCode] = struct{}{}
		}
		return events, open, err
	}
	_, open, err := load()
	if err != nil {
		return nil, err
	}
	if err := reopenUnverifiedRecoveries(tx, asset, metrics, active, open); err != nil {
		return nil, err
	}
	events, _, err := load()
	if err != nil {
		return nil, err
	}
	held := []ruleHit{}
	seen := map[string]struct{}{}
	for _, event := range events {
		if _, ok := active[event.RuleCode]; ok || isOneShotRule(event.RuleCode) {
			continue
		}
		if _, dup := seen[event.RuleCode]; dup {
			continue
		}
		deduction, known := ruleDeductions[event.RuleCode]
		if !known {
			continue
		}
		ok, reason := recoveryVerified(event.RuleCode, metrics, asset.ModelName)
		if ok {
			continue
		}
		seen[event.RuleCode] = struct{}{}
		held = append(held, ruleHit{
			code: event.RuleCode, domain: event.Domain, severity: event.Severity, deduction: deduction,
			value: event.ObservedValue, threshold: event.Threshold,
			evidence: fmt.Sprintf("unrecovered since %s (%s): %s", event.FirstObservedAt.UTC().Format("2006-01-02 15:04Z"), reason, event.Evidence),
		})
	}
	return held, nil
}

// applyHeldHits folds held hits into a scored result.
func applyHeldHits(result *scoreResult, held []ruleHit) {
	if result.score == nil || len(held) == 0 {
		return
	}
	if len(result.evidence) == 1 && result.evidence[0] == "no_v1_rule_hits" {
		result.evidence = api.StringList{}
	}
	all := append(append([]ruleHit{}, result.hits...), held...)
	for _, hit := range held {
		result.deduct(hit)
		result.evidence = append(result.evidence, hit.evidence)
	}
	score, level := scoreAndLevel(all)
	result.score, result.level = &score, level
}

func expectsMetric(model, key string) bool {
	for _, candidate := range features.ExpectedHealthKeys(model) {
		if candidate == key {
			return true
		}
	}
	return false
}

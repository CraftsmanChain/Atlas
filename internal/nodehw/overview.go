package nodehw

import "encoding/json"

// The overview needs membership for live events, but only a few nodes have
// a non-clear baseline. Keep serials, logs and inventory out of this response.
type memoryIndex struct {
	IPs         []string               `json:"ips"`
	Rows        map[string]overviewRow `json:"rows"`
	Corrections []overviewCorrection   `json:"corrections,omitempty"`
}

type overviewDelta struct {
	CE    int `json:"ce,omitempty"`
	UE    int `json:"ue,omitempty"`
	BadKB int `json:"bad_kb,omitempty"`
}

type overviewRow struct {
	Level      string   `json:"level"`
	Hits       []string `json:"hits"`
	HasHistory bool     `json:"has_history,omitempty"`
	Review     *struct {
		Hits     []string       `json:"hits"`
		Interval *overviewDelta `json:"interval_delta,omitempty"`
	} `json:"review,omitempty"`
	Session  *overviewDelta `json:"session_delta,omitempty"`
	Disabled int            `json:"disabled_now,omitempty"`
	Presence []struct {
		Code string `json:"code"`
		Now  int    `json:"now"`
		Max  int    `json:"max_14d"`
	} `json:"presence,omitempty"`
}

type overviewCorrection struct {
	IP   string `json:"ip"`
	Date string `json:"date"`
	Time string `json:"time"`
	New  int    `json:"new"`
}

func overviewIndex(full map[string]json.RawMessage) (json.RawMessage, error) {
	var version string
	if v := full["rule_version"]; v != nil {
		if err := json.Unmarshal(v, &version); err != nil {
			return nil, err
		}
	}
	var memory []struct {
		overviewRow
		IP      string                   `json:"ip"`
		History *struct{}                `json:"history"`
		MC      overviewDelta            `json:"edac_mc"`
		Entries map[string]overviewDelta `json:"edac_entries"`
	}
	if err := json.Unmarshal(full["memory"], &memory); err != nil {
		return nil, err
	}
	idx := memoryIndex{IPs: make([]string, 0, len(memory)), Rows: make(map[string]overviewRow)}
	ce := make(map[string]bool)
	for _, m := range memory {
		idx.IPs = append(idx.IPs, m.IP)
		if version == "node-hw-rules-v2.4" {
			if m.Level != "clear" {
				idx.Rows[m.IP] = overviewRow{Level: m.Level, Hits: m.Hits}
			}
			continue
		}
		if m.MC.CE > 0 {
			ce[m.IP] = true
		}
		for _, entry := range m.Entries {
			if entry.CE > 0 {
				ce[m.IP] = true
			}
		}
		m.HasHistory = m.History != nil
		if m.HasHistory || m.Review != nil {
			m.Presence = nil
		}
		if m.Review != nil && len(m.Review.Hits) == 0 && m.Session != nil && m.Session.CE == 0 {
			m.Session = nil
		}
		if m.Level != "clear" || len(m.Hits) > 0 || len(m.Presence) > 0 ||
			(m.Review != nil && (len(m.Review.Hits) > 0 || m.Review.Interval != nil || m.Session != nil)) {
			idx.Rows[m.IP] = m.overviewRow
		}
	}
	if len(ce) > 0 && full["events"] != nil {
		var events []struct {
			overviewCorrection
			Type, Kind, Source, SN string
			Invalid                bool `json:"time_invalid"`
		}
		if err := json.Unmarshal(full["events"], &events); err != nil {
			return nil, err
		}
		replaced := make(map[[2]string]bool)
		for _, e := range events {
			if e.Type == "memory" && e.Kind == "replaced" && e.SN != "" {
				replaced[[2]string{e.IP, e.SN}] = true
			}
		}
		for _, e := range events {
			if ce[e.IP] && e.Type == "memory" && e.Kind == "ce" && e.Source == "sel" &&
				!e.Invalid && e.New > 0 && !replaced[[2]string{e.IP, e.SN}] {
				idx.Corrections = append(idx.Corrections, e.overviewCorrection)
			}
		}
	}
	return json.Marshal(idx)
}

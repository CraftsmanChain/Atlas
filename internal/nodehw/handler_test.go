package nodehw

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func write(t *testing.T, root, day, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(root, day), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, day, "fleet-hw.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestHandleFleetServesLatestDay(t *testing.T) {
	root := t.TempDir()
	write(t, root, "2026-11-20", `{"schema":"node-hw-fleet-v1","day":"2026-11-20"}`)
	write(t, root, "2026-11-21", `{"schema":"node-hw-fleet-v1","day":"2026-11-21"}`)
	_ = os.MkdirAll(filepath.Join(root, "2026-11-22"), 0o755) // no snapshot yet
	h := NewHandler(root)
	rec := httptest.NewRecorder()
	h.HandleFleet(rec, httptest.NewRequest(http.MethodGet, "/api/v1/hardware/fleet", nil))
	if rec.Code != 200 {
		t.Fatalf("status %d %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Days []string `json:"available_days"`
		Data struct {
			Day string `json:"day"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Data.Day != "2026-11-21" || len(got.Days) != 2 || got.Days[0] != "2026-11-21" {
		t.Fatalf("unexpected %+v", got)
	}
	rec = httptest.NewRecorder()
	h.HandleFleet(rec, httptest.NewRequest(http.MethodGet, "/api/v1/hardware/fleet?day=2026-11-20", nil))
	if rec.Code != 200 || !json.Valid(rec.Body.Bytes()) {
		t.Fatalf("day select failed %d", rec.Code)
	}
}

func TestHandleFleetRejectsBadInput(t *testing.T) {
	root := t.TempDir()
	write(t, root, "2026-11-21", `{"schema":"other"}`)
	h := NewHandler(root)
	for _, c := range []struct {
		url  string
		code int
	}{{"/x?day=../../etc", 400}, {"/x?day=2026-11-21", 404}, {"/x?day=2026-11-19", 404}} {
		rec := httptest.NewRecorder()
		h.HandleFleet(rec, httptest.NewRequest(http.MethodGet, c.url, nil))
		if rec.Code != c.code {
			t.Fatalf("%s: got %d want %d", c.url, rec.Code, c.code)
		}
	}
	rec := httptest.NewRecorder()
	h.HandleFleet(rec, httptest.NewRequest(http.MethodPost, "/x", nil))
	if rec.Code != 405 {
		t.Fatalf("post: %d", rec.Code)
	}
}

func TestHandleFleetSummaryDropsRows(t *testing.T) {
	root := t.TempDir()
	write(t, root, "2026-11-21", `{"schema":"node-hw-fleet-v1","day":"2026-11-21","coverage":{"nodes_total":2},"summary":{"disk":{"total":1}},"disks":[{"ip":"a"}],"memory":[{"ip":"a"}],"nodes":[{"ip":"a"}]}`)
	h := NewHandler(root)
	for i := 0; i < 2; i++ { // second call hits the cache
		rec := httptest.NewRecorder()
		h.HandleFleet(rec, httptest.NewRequest(http.MethodGet, "/x?summary=1", nil))
		var got struct {
			Data map[string]json.RawMessage `json:"data"`
		}
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &got) != nil {
			t.Fatalf("status %d %s", rec.Code, rec.Body.String())
		}
		if _, ok := got.Data["disks"]; ok {
			t.Fatal("summary must not include disks")
		}
		if string(got.Data["day"]) != `"2026-11-21"` || got.Data["coverage"] == nil || got.Data["summary"] == nil {
			t.Fatalf("missing header fields: %s", rec.Body.String())
		}
	}
	rec := httptest.NewRecorder()
	h.HandleFleet(rec, httptest.NewRequest(http.MethodGet, "/x", nil))
	if !json.Valid(rec.Body.Bytes()) || !strings.Contains(rec.Body.String(), `"disks"`) {
		t.Fatal("full snapshot must still include rows")
	}
}

func TestOverviewSummaryCompactAndIsolated(t *testing.T) {
	root := t.TempDir()
	day := "2026-12-15"
	write(t, root, day, `{"schema":"node-hw-fleet-v1","rule_version":"node-hw-rules-v2.2","day":"2026-12-15",
		"coverage":{"nodes_total":3},"summary":{"memory":{"nodes":3,"dimms":96}},
		"memory":[
		  {"ip":"a","level":"clear","hits":[],"history":{"hits":["old-log"]},"edac_mc":{"ce":4}},
		  {"ip":"b","level":"critical","hits":["mem_h3_bad_page"],"history":{"dimm_issues":[{"sn":"private-serial"}]}},
		  {"ip":"c","level":"clear","hits":[],"review":{"hits":["memory_interval_growth"],"interval_delta":{"ce":1},"dimm_issues":[{"sn":"private-serial"}]}}],
		"events":[
		  {"ip":"a","type":"memory","kind":"ce","source":"sel","sn":"private-serial","new":3,"date":"2026-12-15","time":"01:02:03"},
		  {"ip":"a","type":"memory","kind":"ce","source":"sel","new":4,"time_invalid":true},
		  {"ip":"a","type":"memory","kind":"ce","source":"sel","new":4,"sn":"old"},
		  {"ip":"a","type":"memory","kind":"replaced","sn":"old"},
		  {"ip":"b","type":"memory","kind":"ce","source":"sel","new":5}],
		"disks":[{"serial":"private-serial"}],"nodes":[{"host":"private-host"}]}`)
	h := NewHandler(root)
	get := func(mode string) string {
		t.Helper()
		rec := httptest.NewRecorder()
		h.HandleFleet(rec, httptest.NewRequest(http.MethodGet, "/x?summary="+mode, nil))
		if rec.Code != http.StatusOK || !json.Valid(rec.Body.Bytes()) {
			t.Fatalf("invalid response for %q: %d", mode, rec.Code)
		}
		return rec.Body.String()
	}
	out := get("overview")
	for _, excluded := range []string{"private-", "old-log", `"disks"`, `"dimm_issues"`, `"events"`} {
		if strings.Contains(out, excluded) {
			t.Fatalf("unexpected field %q", excluded)
		}
	}
	var result struct {
		Data struct {
			Index memoryIndex `json:"memory_index"`
		} `json:"data"`
	}
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatal(err)
	}
	index := result.Data.Index
	if len(index.IPs) != 3 || len(index.Rows) != 2 || !index.Rows["b"].HasHistory || index.Rows["c"].Review.Interval.CE != 1 {
		t.Fatalf("bad baseline: %+v", index)
	}
	if len(index.Corrections) != 1 || index.Corrections[0].New != 3 || index.Corrections[0].IP != "a" {
		t.Fatalf("unexpected correction set: %+v", index.Corrections)
	}
	if strings.Contains(get("1"), "memory_index") || get("overview") != out || !strings.Contains(get(""), "private-serial") {
		t.Fatal("summary, overview and full response caches must remain independent")
	}
	// Invalidate both projections on a same-day replacement. An older request
	// finishing later must not overwrite the new day's cached projection.
	stale, err := h.load(day)
	if err != nil {
		t.Fatal(err)
	}
	write(t, root, day, `{"schema":"node-hw-fleet-v1","day":"2026-12-15","rule_version":"node-hw-rules-v2.4","memory":[{"ip":"fresh","level":"critical","hits":["mem_h17_edac_ue"]}],"summary":{"memory":{"dimms":32}}}`)
	stamp := time.Now().Add(time.Minute)
	if err := os.Chtimes(filepath.Join(root, day, "fleet-hw.json"), stamp, stamp); err != nil {
		t.Fatal(err)
	}
	newBody := get("overview")
	if !strings.Contains(newBody, "fresh") || !strings.Contains(get("1"), `"dimms":32`) {
		t.Fatal("stale overview")
	}
	if _, err := h.summaryOf("overview", stale); err != nil {
		t.Fatal(err)
	}
	if get("overview") != newBody {
		t.Fatal("stale request replaced current projection")
	}
}

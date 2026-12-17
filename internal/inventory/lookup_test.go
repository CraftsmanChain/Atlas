package inventory

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"atlas/internal/prometheus"
	"atlas/pkg/api"
	"atlas/pkg/storage"
)

type fakeLookupQuerier map[string][]prometheus.Sample

func (f fakeLookupQuerier) Query(_ context.Context, q string) ([]prometheus.Sample, error) {
	return f[q], nil
}

func TestLookupHostnameAndBMCBatch(t *testing.T) {
	db, err := storage.InitDB(t.TempDir() + "/atlas.db")
	if err != nil {
		t.Fatal(err)
	}
	db.Create(&api.GPUNode{NodeIP: "192.0.2.11", Hostname: "demo-gpu01", BMCIP: "192.0.2.12", State: "up", Lifecycle: "active"})
	db.Create(&api.InfrastructureAsset{AssetKey: "ops:1", Source: "ops_host", IPAddress: "192.0.2.21", Name: "demo-cpu02", Present: true})
	db.Create(&api.InfrastructureAsset{AssetKey: "ops:2", Source: "ops_host", IPAddress: "192.0.2.13", Name: "ubuntu", Present: true})
	db.Create(&api.InfrastructureAsset{AssetKey: "ops:3", Source: "ops_host", IPAddress: "192.0.2.14", Name: "ubuntu", Present: true})
	h := NewLookupHandler(db)
	if err := db.Create(&api.LookupBatchGrant{IP: "192.0.2.1", ExpiresAt: h.now().Add(time.Hour)}).Error; err != nil {
		t.Fatal(err)
	}
	h.SetQuerier(fakeLookupQuerier{
		lookupUnameExpr: {{Metric: map[string]string{"nodename": "demo-cpu01", "instance": "192.0.2.20:9100"}}},
		lookupBMCExpr: {{Metric: map[string]string{"host_ip": "192.0.2.20", "instance": "192.0.2.15"}},
			{Metric: map[string]string{"host_ip": "192.0.2.11", "instance": "192.0.2.12"}}},
	})
	call := func(mode string, lines string) map[string]LookupResult {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"mode": mode, "items": strings.Split(lines, "\n")})
		rec := httptest.NewRecorder()
		h.HandleLookup(rec, httptest.NewRequest(http.MethodPost, "/api/v1/tools/lookup", bytes.NewReader(body)))
		if rec.Code != http.StatusOK {
			t.Fatalf("%d %s", rec.Code, rec.Body.String())
		}
		var payload struct {
			Data struct {
				Results []LookupResult `json:"results"`
			} `json:"data"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &payload)
		out := map[string]LookupResult{}
		for _, r := range payload.Data.Results {
			out[r.Input] = r
		}
		if len(payload.Data.Results) != len(out) {
			t.Fatalf("results lost order/dups: %+v", payload.Data.Results)
		}
		return out
	}
	got := call(LookupHostToIP, "Demo-CPU01\n demo-cpu02 \n\nnope\nubuntu\ndemo-gpu01")
	if r := got["Demo-CPU01"]; r.Status != "ok" || r.Values[0] != "192.0.2.20" {
		t.Fatalf("uname lookup: %+v", r)
	}
	if r := got["demo-cpu02"]; r.Status != "ok" || r.Values[0] != "192.0.2.21" {
		t.Fatalf("asset lookup: %+v", r)
	}
	if got["nope"].Status != "not_found" || got["ubuntu"].Status != "ambiguous" || len(got["ubuntu"].Values) != 2 {
		t.Fatalf("not_found / ambiguous: %+v", got)
	}
	bmc := call(LookupIPToBMC, "192.0.2.20\n192.0.2.11\n192.0.2.18\ndemo-cpu01\nnot-a-host")
	if r := bmc["192.0.2.20"]; r.Status != "ok" || r.Values[0] != "192.0.2.15" {
		t.Fatalf("bmc: %+v", r)
	}
	if r := bmc["192.0.2.11"]; r.Status != "ok" || len(r.Values) != 1 || len(r.Sources) != 2 {
		t.Fatalf("bmc merged sources: %+v", r)
	}
	if bmc["192.0.2.18"].Status != "not_found" || bmc["not-a-host"].Status != "invalid" {
		t.Fatalf("bmc misses: %+v", bmc)
	}
	if r := bmc["demo-cpu01"]; r.Status != "ok" || r.ResolvedIP != "192.0.2.20" || r.Values[0] != "192.0.2.15" {
		t.Fatalf("hostname input for bmc: %+v", r)
	}
}

func TestLookupBatchAccessBoundary(t *testing.T) {
	db, err := storage.InitDB(t.TempDir() + "/lookup.db")
	if err != nil {
		t.Fatal(err)
	}
	h := NewLookupHandler(db)
	now := time.Now().UTC()
	h.now = func() time.Time { return now }
	call := func(method, path, body, peer string, handler http.HandlerFunc) int {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.RemoteAddr = peer
		r.Header.Set("X-Forwarded-For", "192.0.2.1")
		rec := httptest.NewRecorder()
		handler(rec, r)
		return rec.Code
	}
	const peer = "192.0.2.1:2000"
	for _, c := range []struct{ method, path, body string }{
		{"GET", "/?mode=os_ip_to_bmc_ip&q=a,b", ""},
		{"POST", "/", `{"mode":"os_ip_to_bmc_ip","items":["a","b"]}`},
		{"POST", "/", `{"mode":"os_ip_to_bmc_ip","batch":true,"items":["a"]}`},
	} {
		if got := call(c.method, c.path, c.body, peer, h.HandleLookup); got != 401 {
			t.Fatalf("unguarded batch: %d", got)
		}
	}
	if got := call("POST", "/", "", "192.0.2.1:100", h.HandleBatchAccess); got != 401 {
		t.Fatal(got)
	}
	if got := call("GET", "/?mode=os_ip_to_bmc_ip&q=a", "", peer, h.HandleLookup); got != 200 {
		t.Fatal(got)
	}
	if err := db.Create(&api.LookupBatchGrant{IP: "192.0.2.1", ExpiresAt: now.Add(48 * time.Hour)}).Error; err != nil {
		t.Fatal(err)
	}
	if got := call("GET", "/", "", peer, h.HandleBatchAccess); got != 204 {
		t.Fatal(got)
	}
	if got := call("GET", "/", "", "192.0.2.2:2000", h.HandleBatchAccess); got != 401 {
		t.Fatal(got)
	}
	now = now.Add(48 * time.Hour)
	if got := call("GET", "/", "", peer, h.HandleBatchAccess); got != 401 {
		t.Fatal(got)
	}
}

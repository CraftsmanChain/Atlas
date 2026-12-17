package inventory

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"atlas/internal/prometheus"
	"atlas/pkg/api"
	"atlas/pkg/storage"
)

// Ops tools / 信息查询 (2026-12-02): read-only batch lookups for operators.
//
//	hostname_to_os_ip  system hostname  -> OS IP
//	os_ip_to_bmc_ip    OS IP            -> BMC IP (a hostname input is resolved to its OS IP first)
//
// Sources, merged (a value seen by several sources is listed once):
//
//	hostname: node_exporter node_uname_info{nodename} (live, last 1d), Atlas GPU nodes, asset registry
//	          (ops_host name = system hostname, asset_machine name = rack label)
//	BMC:      ipmi_exporter up{host_ip} -> instance (live, last 1d), Atlas GPU nodes bmc_ip, ipmi_exporter targets
//
// Monitoring is optional: without it the lookup falls back to the database and says so in index.monitoring.
const (
	LookupHostToIP  = "hostname_to_os_ip"
	LookupIPToBMC   = "os_ip_to_bmc_ip"
	lookupMaxItems  = 5000
	lookupCacheTTL  = 2 * time.Minute
	lookupUnameExpr = `max by (nodename, instance, host_ip) (last_over_time(node_uname_info[1d]))`
	lookupBMCExpr   = `max by (instance, host_ip) (last_over_time(up{job="ipmi_exporter"}[1d]))`
)

type lookupQuerier interface {
	Query(ctx context.Context, query string) ([]prometheus.Sample, error)
}

type LookupHandler struct {
	db      *storage.DB
	mu      sync.Mutex
	querier lookupQuerier
	cached  *lookupIndex
	now     func() time.Time
}

type lookupIndex struct {
	hosts      map[string]map[string][]string // lower(hostname) -> ip -> sources
	bmcs       map[string]map[string][]string // os ip -> bmc ip -> sources
	monitoring string                         // ok / unavailable / error: <msg>
	builtAt    time.Time
}

type LookupResult struct {
	Input      string   `json:"input"`
	Status     string   `json:"status"` // ok / not_found / ambiguous / invalid
	Values     []string `json:"values"`
	Sources    []string `json:"sources,omitempty"`
	ResolvedIP string   `json:"resolved_ip,omitempty"` // os_ip_to_bmc_ip with a hostname input
}

func NewLookupHandler(db *storage.DB) *LookupHandler {
	return &LookupHandler{db: db, now: time.Now}
}

// SetQuerier attaches the monitoring client once it exists (inventory may be disabled).
func (h *LookupHandler) SetQuerier(q lookupQuerier) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.querier, h.cached = q, nil
}

func (h *LookupHandler) HandleLookup(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Batch bool     `json:"batch"`
		Mode  string   `json:"mode"`
		Items []string `json:"items"`
	}
	switch r.Method {
	case http.MethodPost:
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON body")
			return
		}
	case http.MethodGet:
		req.Batch = r.URL.Query().Get("batch") == "true"
		req.Mode = r.URL.Query().Get("mode")
		req.Items = strings.Split(r.URL.Query().Get("q"), ",")
	default:
		methodNotAllowed(w)
		return
	}
	if req.Mode != LookupHostToIP && req.Mode != LookupIPToBMC {
		writeError(w, http.StatusBadRequest, "mode must be hostname_to_os_ip or os_ip_to_bmc_ip")
		return
	}
	items := make([]string, 0, len(req.Items))
	for _, item := range req.Items {
		if v := cleanLookupInput(item); v != "" {
			items = append(items, v)
		}
	}
	if len(items) == 0 {
		writeError(w, http.StatusBadRequest, "no input")
		return
	}
	if len(items) > lookupMaxItems {
		writeError(w, http.StatusBadRequest, "too many lines (max 5000)")
		return
	}
	if (req.Batch || len(items) > 1) && !h.requireBatchGrant(w, r) {
		return
	}
	idx := h.index(r.Context())
	results := make([]LookupResult, len(items))
	summary := map[string]int{"ok": 0, "not_found": 0, "ambiguous": 0, "invalid": 0}
	for i, item := range items {
		if req.Mode == LookupHostToIP {
			results[i] = idx.hostToIP(item)
		} else {
			results[i] = idx.ipToBMC(item)
		}
		summary[results[i].Status]++
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"mode": req.Mode, "results": results, "summary": summary,
		"index": map[string]any{"monitoring": idx.monitoring, "hostnames": len(idx.hosts), "bmc_mappings": len(idx.bmcs), "built_at": idx.builtAt.Format(time.RFC3339)},
	}})
}

// cleanLookupInput keeps one token per line: surrounding spaces, quotes and list separators are dropped.
func cleanLookupInput(s string) string {
	s = strings.TrimSpace(strings.Trim(strings.TrimSpace(s), `"',;`))
	if f := strings.Fields(s); len(f) > 0 {
		s = f[0]
	}
	return s
}

func (x *lookupIndex) hostToIP(input string) LookupResult {
	res := LookupResult{Input: input, Values: []string{}}
	ips := x.hosts[strings.ToLower(input)]
	if len(ips) == 0 && !strings.Contains(input, ".") {
		// short name typed for an FQDN, or FQDN typed for a short name
		for name, v := range x.hosts {
			if strings.HasPrefix(name, strings.ToLower(input)+".") {
				ips = mergeSourceMaps(ips, v)
			}
		}
	}
	return fill(res, ips)
}

func (x *lookupIndex) ipToBMC(input string) LookupResult {
	res := LookupResult{Input: input, Values: []string{}}
	ip := input
	if host, _, err := net.SplitHostPort(input); err == nil {
		ip = host
	}
	if net.ParseIP(ip) == nil {
		byName := x.hostToIP(input)
		if byName.Status != "ok" {
			if byName.Status == "not_found" {
				byName.Status = "invalid" // neither an IP nor a known hostname
			}
			byName.Values = []string{}
			return byName
		}
		ip, res.ResolvedIP = byName.Values[0], byName.Values[0]
	}
	return fill(res, x.bmcs[ip])
}

func fill(res LookupResult, values map[string][]string) LookupResult {
	if len(values) == 0 {
		res.Status = "not_found"
		return res
	}
	sources := map[string]bool{}
	for v, src := range values {
		res.Values = append(res.Values, v)
		for _, s := range src {
			sources[s] = true
		}
	}
	sort.Slice(res.Values, func(i, j int) bool { return bytesForIP(res.Values[i]) < bytesForIP(res.Values[j]) })
	for s := range sources {
		res.Sources = append(res.Sources, s)
	}
	sort.Strings(res.Sources)
	res.Status = "ok"
	if len(res.Values) > 1 {
		res.Status = "ambiguous"
	}
	return res
}

func mergeSourceMaps(dst, src map[string][]string) map[string][]string {
	if dst == nil {
		dst = map[string][]string{}
	}
	for k, v := range src {
		for _, s := range v {
			add(dst, k, s)
		}
	}
	return dst
}

func add(m map[string][]string, value, source string) {
	for _, s := range m[value] {
		if s == source {
			return
		}
	}
	m[value] = append(m[value], source)
}

func (h *LookupHandler) index(ctx context.Context) *lookupIndex {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.cached != nil && h.now().Sub(h.cached.builtAt) < lookupCacheTTL {
		return h.cached
	}
	idx := &lookupIndex{hosts: map[string]map[string][]string{}, bmcs: map[string]map[string][]string{}, builtAt: h.now()}
	put := func(m map[string]map[string][]string, key, value, source string) {
		key, value = strings.TrimSpace(key), strings.TrimSpace(value)
		if key == "" || value == "" {
			return
		}
		if m[key] == nil {
			m[key] = map[string][]string{}
		}
		add(m[key], value, source)
	}
	putHost := func(name, ip, source string) {
		if net.ParseIP(ip) != nil {
			put(idx.hosts, strings.ToLower(name), ip, source)
		}
	}
	putBMC := func(osIP, bmc, source string) {
		if net.ParseIP(osIP) != nil && net.ParseIP(bmc) != nil {
			put(idx.bmcs, osIP, bmc, source)
		}
	}
	idx.monitoring = "unavailable"
	if h.querier != nil {
		qctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		uname, err1 := h.querier.Query(qctx, lookupUnameExpr)
		ipmi, err2 := h.querier.Query(qctx, lookupBMCExpr)
		cancel()
		switch {
		case err1 != nil:
			idx.monitoring = "error: " + err1.Error()
		case err2 != nil:
			idx.monitoring = "error: " + err2.Error()
		default:
			idx.monitoring = "ok"
		}
		for _, s := range uname {
			ip := s.Metric["host_ip"]
			if ip == "" {
				ip = instanceIP(s.Metric["instance"])
			}
			putHost(s.Metric["nodename"], ip, "node_exporter")
		}
		for _, s := range ipmi {
			putBMC(s.Metric["host_ip"], instanceIP(s.Metric["instance"]), "ipmi_exporter")
		}
	}
	var nodes []api.GPUNode
	h.db.Where("lifecycle <> ?", "retired").Find(&nodes)
	for _, n := range nodes {
		putHost(n.Hostname, n.NodeIP, "atlas_node")
		putBMC(n.NodeIP, n.BMCIP, "atlas_node")
	}
	var assets []api.InfrastructureAsset
	h.db.Where("present = ?", true).Find(&assets)
	assetSource := map[string]string{"ops_host": "asset_ops_host", "asset_machine": "asset_machine"}
	for _, a := range assets {
		if source := assetSource[a.Source]; source != "" {
			putHost(a.Name, a.IPAddress, source)
		}
	}
	var targets []api.CollectorTarget
	h.db.Where("job = ?", "ipmi_exporter").Find(&targets)
	for _, t := range targets {
		putBMC(t.NodeIP, t.TargetIP, "ipmi_target")
	}
	h.cached = idx
	return idx
}

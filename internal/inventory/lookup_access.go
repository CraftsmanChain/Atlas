package inventory

import (
	"net"
	"net/http"
	"time"

	"atlas/pkg/api"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm/clause"
)

const batchTokenHash = "$2y$10$oDBuz9dyjPQwIJG.i9U9fuoeG2SC4UFOQcP5W5B7SKd3PnK3mZTBe"

func lookupPeer(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if ip := net.ParseIP(host); ip != nil {
		return ip.String()
	}
	return ""
}

func (h *LookupHandler) requireBatchGrant(w http.ResponseWriter, r *http.Request) bool {
	var n int64
	if err := h.db.WithContext(r.Context()).Model(&api.LookupBatchGrant{}).Where("ip = ? AND expires_at > ?", lookupPeer(r), h.now()).Count(&n).Error; err != nil {
		writeError(w, 500, "batch access unavailable")
		return false
	}
	if n == 0 {
		writeError(w, 401, "API Token required")
		return false
	}
	return true
}

func (h *LookupHandler) HandleBatchAccess(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	switch r.Method {
	case http.MethodGet:
		if !h.requireBatchGrant(w, r) {
			return
		}
	case http.MethodPost:
		ip := lookupPeer(r)
		token := r.Header.Get("X-Atlas-Lookup-Token")
		if ip == "" || len(token) == 0 || len(token) > 72 || bcrypt.CompareHashAndPassword([]byte(batchTokenHash), []byte(token)) != nil {
			writeError(w, 401, "Invalid API Token")
			return
		}
		grant := api.LookupBatchGrant{IP: ip, ExpiresAt: h.now().Add(48 * time.Hour)}
		if err := h.db.WithContext(r.Context()).Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "ip"}}, DoUpdates: clause.AssignmentColumns([]string{"expires_at"})}).Create(&grant).Error; err != nil {
			writeError(w, 500, "batch access unavailable")
			return
		}
	default:
		methodNotAllowed(w)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

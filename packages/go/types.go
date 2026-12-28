package kora

import (
	"encoding/json"
	"time"
)

type ForwardResponse struct {
	Ok        bool            `json:"ok"`
	ID        string          `json:"id"`
	Status    int             `json:"status"`
	Body      json.RawMessage `json:"body"`
	Timestamp int64           `json:"timestamp"`
}

type ValidationResponse struct {
	Valid     bool           `json:"valid"`
	Code      string         `json:"code"`
	Message   string         `json:"message"`
	License   map[string]any `json:"license"`
	Timestamp int64          `json:"timestamp"`
}

func (r *ValidationResponse) Has(addon string) bool {
	addons, _ := r.License["addons"].([]any)
	for _, entry := range addons {
		if fields, ok := entry.(map[string]any); ok && fields["code"] == addon {
			return true
		}
	}
	return false
}

type DeactivationResponse struct {
	Success   bool   `json:"success"`
	Code      string `json:"code"`
	Message   string `json:"message"`
	Removed   int    `json:"removed"`
	Timestamp int64  `json:"timestamp"`
}

type OfflineLicense struct {
	Key          string              `json:"key"`
	LicenseID    int64               `json:"license_id"`
	Status       string              `json:"status"`
	Product      map[string]any      `json:"product"`
	Customer     map[string]any      `json:"customer"`
	Addons       []string            `json:"addons"`
	AddonCodes   []string            `json:"addon_codes"`
	Whitelists   map[string][]string `json:"whitelists"`
	ExpiresAt    *time.Time          `json:"expires_at"`
	IssuedAt     time.Time           `json:"issued_at"`
	RefreshAfter time.Time           `json:"refresh_after"`
}

func (l *OfflineLicense) Has(addon string) bool {
	for _, code := range l.AddonCodes {
		if code == addon {
			return true
		}
	}
	return false
}

type Page struct {
	Total int
	Rows  []map[string]any
}

type UpdateInfo struct {
	Version  string `json:"version"`
	Download string `json:"download"`
	Sha256   string `json:"sha256"`
	Md5      string `json:"md5"`
	Size     int64  `json:"size"`
	Notes    string `json:"notes"`
}

type UpdateResult struct {
	Updated bool
	Version string
	Path    string
}

type CustomerField struct {
	Key      string   `json:"key"`
	Label    string   `json:"label"`
	Type     string   `json:"type"`
	Options  []string `json:"options"`
	Required bool     `json:"required"`
	Column   bool     `json:"column"`
}

type CustomerFields struct {
	NameFormat string          `json:"name_format"`
	Notes      bool            `json:"notes"`
	Total      int             `json:"total"`
	Fields     []CustomerField `json:"fields"`
}

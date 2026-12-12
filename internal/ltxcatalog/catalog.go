// Package ltxcatalog stores complete, browser-observed public catalogue snapshots.
// A failed or partial import never replaces the last successful snapshot.
// Incremental imports are still complete snapshots (the extension merges new
// entries into the previous cache); they only keep the last full-sync time.
package ltxcatalog

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const MaxItems = 100000
const MaxBytes = 16 << 20
const Source = "https://ltxlib.dpdns.org"

type Item struct {
	Code    string `json:"code"`
	Pending bool   `json:"pending"`
}
type Snapshot struct {
	Source    string    `json:"source"`
	Complete  bool      `json:"complete"`
	Total     int       `json:"total"`
	Confirmed int       `json:"confirmed"`
	Pending   int       `json:"pending"`
	UpdatedAt time.Time `json:"updated_at"`
	// FullSyncedAt is server-assigned; incremental imports carry it forward.
	FullSyncedAt time.Time `json:"full_synced_at"`
	// LatestAddedAt is the newest site ingest time seen, the starting point of
	// the next incremental scan.
	LatestAddedAt *time.Time `json:"latest_added_at,omitempty"`
	Items         []Item     `json:"items"`
}

// ErrNoFullSnapshot rejects incremental imports without a full-sync baseline.
var ErrNoFullSnapshot = errors.New("no complete catalogue to update incrementally")

var mu sync.Mutex
var codePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 ._-]{0,127}$`)

func Key(code string) string {
	return strings.NewReplacer("-", "", "_", "", " ", "").Replace(strings.ToUpper(strings.TrimSpace(code)))
}

func Validate(s Snapshot) error {
	if s.Source != Source || !s.Complete || s.Total <= 0 || s.Total > MaxItems || len(s.Items) != s.Total || s.Pending < 0 || s.Confirmed < 0 || s.Pending+s.Confirmed != s.Total {
		return errors.New("incomplete catalogue snapshot")
	}
	seen := make(map[string]bool, s.Total)
	pending := 0
	for _, item := range s.Items {
		key := Key(item.Code)
		if !codePattern.MatchString(item.Code) || key == "" || seen[key] {
			return errors.New("invalid or duplicate catalogue code")
		}
		seen[key] = true
		if item.Pending {
			pending++
		}
	}
	if pending != s.Pending {
		return errors.New("catalogue status counts do not match")
	}
	if s.LatestAddedAt != nil && s.LatestAddedAt.IsZero() {
		return errors.New("invalid catalogue ingest time")
	}
	return nil
}

func Load(root string) (Snapshot, error) {
	mu.Lock()
	defer mu.Unlock()
	return load(root)
}

func load(root string) (Snapshot, error) {
	var s Snapshot
	if root == "" {
		return s, errors.New("catalogue storage unavailable")
	}
	f, err := os.Open(filepath.Join(root, "ltx", "catalog.json"))
	if errors.Is(err, os.ErrNotExist) {
		return Snapshot{Source: Source, Items: []Item{}}, nil
	}
	if err != nil {
		return s, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, MaxBytes+1))
	if err != nil {
		return s, err
	}
	if len(raw) > MaxBytes {
		return s, errors.New("catalogue cache too large")
	}
	if err := json.Unmarshal(raw, &s); err != nil {
		return s, err
	}
	if err := Validate(s); err != nil {
		return s, err
	}
	if s.FullSyncedAt.IsZero() {
		// Caches written before incremental sync existed were always full.
		s.FullSyncedAt = s.UpdatedAt
	}
	return s, nil
}

// Save replaces the cache. A full import resets the full-sync time; an
// incremental import requires a previous complete cache and keeps its time.
func Save(root string, s Snapshot, incremental bool) (Snapshot, error) {
	mu.Lock()
	defer mu.Unlock()
	if root == "" {
		return s, errors.New("catalogue storage unavailable")
	}
	if err := Validate(s); err != nil {
		return s, err
	}
	now := time.Now().UTC()
	s.FullSyncedAt = now
	if incremental {
		previous, err := load(root)
		if err != nil {
			return s, err
		}
		if !previous.Complete {
			return s, ErrNoFullSnapshot
		}
		s.FullSyncedAt = previous.FullSyncedAt
	}
	if s.LatestAddedAt != nil {
		latest := s.LatestAddedAt.UTC()
		s.LatestAddedAt = &latest
	}
	s.UpdatedAt = now
	raw, err := json.Marshal(s)
	if err != nil || len(raw) > MaxBytes {
		return s, errors.New("catalogue serialization failed")
	}
	dir := filepath.Join(root, "ltx")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return s, err
	}
	f, err := os.CreateTemp(dir, ".catalog-*.json")
	if err != nil {
		return s, err
	}
	defer os.Remove(f.Name())
	_, writeErr := f.Write(raw)
	if writeErr == nil {
		writeErr = f.Sync()
	}
	closeErr := f.Close()
	if writeErr != nil {
		return s, writeErr
	}
	if closeErr != nil {
		return s, closeErr
	}
	if err := os.Rename(f.Name(), filepath.Join(dir, "catalog.json")); err != nil {
		return s, fmt.Errorf("replace catalogue cache: %w", err)
	}
	return s, nil
}

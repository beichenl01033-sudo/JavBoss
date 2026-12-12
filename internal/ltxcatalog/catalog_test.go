package ltxcatalog

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSnapshotValidationAndLastCompleteCache(t *testing.T) {
	root := t.TempDir()
	empty, err := Load(root)
	if err != nil || empty.Complete || len(empty.Items) != 0 {
		t.Fatalf("empty: %+v, %v", empty, err)
	}
	good := Snapshot{Source: Source, Complete: true, Total: 2, Confirmed: 1, Pending: 1, Items: []Item{{Code: "ABC-123"}, {Code: "DEF-456", Pending: true}}}
	saved, err := Save(root, good, false)
	if err != nil || saved.UpdatedAt.IsZero() {
		t.Fatal(err)
	}
	for _, change := range []func(*Snapshot){
		func(s *Snapshot) { s.Complete = false }, func(s *Snapshot) { s.Total = 3 }, func(s *Snapshot) { s.Pending = 0 },
		func(s *Snapshot) { s.Source = "https://evil.test" }, func(s *Snapshot) { s.Items = []Item{{Code: "abc_123"}, {Code: "ABC-123", Pending: true}} },
		func(s *Snapshot) { s.Items = []Item{{Code: "../private"}, {Code: "DEF-456", Pending: true}} },
	} {
		bad := good
		change(&bad)
		if _, err := Save(root, bad, false); err == nil {
			t.Fatal("invalid snapshot accepted")
		}
		current, err := Load(root)
		if err != nil || !current.UpdatedAt.Equal(saved.UpdatedAt) || current.Total != 2 {
			t.Fatalf("old cache changed: %+v, %v", current, err)
		}
	}
	// Replacement persists on disk and does not depend on the server process.
	good.Items[0].Code = "GHI-789"
	if _, err := Save(root, good, false); err != nil {
		t.Fatal(err)
	}
	current, err := Load(root)
	if err != nil || current.Items[0].Code != "GHI-789" {
		t.Fatal(current, err)
	}
	raw, err := os.ReadFile(filepath.Join(root, "ltx", "catalog.json"))
	if err != nil || !json.Valid(raw) {
		t.Fatal(err)
	}
}
func TestLtxIncrementalSaveKeepsFullSyncTimeAndIngestWatermark(t *testing.T) {
	root := t.TempDir()
	base := Snapshot{Source: Source, Complete: true, Total: 1, Confirmed: 1, Items: []Item{{Code: "ABC-123"}}}
	if _, err := Save(root, base, true); !errors.Is(err, ErrNoFullSnapshot) {
		t.Fatalf("incremental without baseline: %v", err)
	}
	full, err := Save(root, base, false)
	if err != nil || full.FullSyncedAt.IsZero() || full.LatestAddedAt != nil {
		t.Fatal(full, err)
	}
	time.Sleep(2 * time.Millisecond)
	added := time.Date(2026, 12, 11, 23, 28, 35, 0, time.FixedZone("x", 3600))
	next := Snapshot{Source: Source, Complete: true, Total: 2, Confirmed: 1, Pending: 1, LatestAddedAt: &added,
		FullSyncedAt: time.Unix(1, 0), Items: []Item{{Code: "ABC-123"}, {Code: "NEW-001", Pending: true}}}
	saved, err := Save(root, next, true)
	if err != nil || !saved.FullSyncedAt.Equal(full.FullSyncedAt) || !saved.UpdatedAt.After(full.UpdatedAt) {
		t.Fatalf("incremental: %+v, %v", saved, err)
	}
	current, err := Load(root)
	if err != nil || current.Total != 2 || !current.FullSyncedAt.Equal(full.FullSyncedAt) || current.LatestAddedAt == nil || !current.LatestAddedAt.Equal(added) || current.LatestAddedAt.Location() != time.UTC {
		t.Fatalf("reload: %+v, %v", current, err)
	}
	refreshed, err := Save(root, next, false)
	if err != nil || !refreshed.FullSyncedAt.After(full.FullSyncedAt) {
		t.Fatal(refreshed, err)
	}
	zero := time.Time{}
	next.LatestAddedAt = &zero
	if _, err := Save(root, next, false); err == nil {
		t.Fatal("zero ingest time accepted")
	}
}

func TestLtxLegacyCacheUsesUpdatedAtAsFullSyncTime(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "ltx"), 0700); err != nil {
		t.Fatal(err)
	}
	legacy := `{"source":"https://ltxlib.dpdns.org","complete":true,"total":1,"confirmed":1,"pending":0,"updated_at":"2026-11-24T00:00:00Z","items":[{"code":"ABC-123","pending":false}]}`
	if err := os.WriteFile(filepath.Join(root, "ltx", "catalog.json"), []byte(legacy), 0600); err != nil {
		t.Fatal(err)
	}
	s, err := Load(root)
	if err != nil || !s.FullSyncedAt.Equal(time.Date(2026, 11, 24, 0, 0, 0, 0, time.UTC)) || s.LatestAddedAt != nil {
		t.Fatal(s, err)
	}
}

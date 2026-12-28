package db

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"javboss/internal/models"
)

func TestHighlightViewStatsGroupByHighlight(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "views.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB, _ := store.DB(); _ = sqlDB.Close() })
	s := NewStore(store)
	ctx := context.Background()
	videos := []models.Video{{Fingerprint: "a"}, {Fingerprint: "b"}}
	for i := range videos {
		if err := store.Create(&videos[i]).Error; err != nil {
			t.Fatal(err)
		}
	}
	base := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
	for i, view := range []struct {
		video int64
		time  float64
		mode  string
	}{{videos[0].ID, 12.5, "single"}, {videos[0].ID, 12.5, "grid"}, {videos[0].ID, 60, "single"}, {videos[1].ID, 0, "grid"}} {
		if err := s.RecordHighlightView(ctx, view.video, view.time, view.mode, base.Add(time.Duration(i)*time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	stats, err := s.HighlightViewStats(ctx, videos[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	byTime := map[float64]HighlightViewStat{}
	for _, stat := range stats {
		byTime[stat.HighlightTime] = stat
	}
	if len(stats) != 2 || byTime[12.5].Count != 2 || !byTime[12.5].LastViewedAt.Equal(base.Add(time.Hour)) || byTime[60].Count != 1 {
		t.Fatalf("stats = %+v", stats)
	}
	all, err := s.HighlightViewStats(ctx)
	if err != nil || len(all) != 3 {
		t.Fatalf("all stats = %+v, %v", all, err)
	}
	// Deleting a video removes its views.
	if err := store.Delete(&videos[1]).Error; err != nil {
		t.Fatal(err)
	}
	if all, _ := s.HighlightViewStats(ctx); len(all) != 2 {
		t.Fatalf("views outlived their video: %+v", all)
	}
}

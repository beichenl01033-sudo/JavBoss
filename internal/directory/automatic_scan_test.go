package directory

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"javboss/internal/db"
	"javboss/internal/models"
)

func resetAutomaticScanAttempts(t *testing.T) {
	t.Helper()
	clear := func() {
		automaticScanAttempts.Range(func(key, _ any) bool {
			automaticScanAttempts.Delete(key)
			return true
		})
	}
	clear()
	t.Cleanup(clear)
}

func TestAutomaticScanDue(t *testing.T) {
	resetAutomaticScanAttempts(t)
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	finished := func(ago time.Duration) models.DirectoryScanSummary {
		return models.DirectoryScanSummary{FinishedAtUnixMS: now.Add(-ago).UnixMilli()}
	}
	for _, tc := range []struct {
		name string
		dir  models.Directory
		want bool
	}{
		{"never scanned", models.Directory{ID: 1, Enabled: true}, true},
		{"interval elapsed", models.Directory{ID: 2, Enabled: true, LastScanSummary: finished(time.Hour)}, true},
		{"recently scanned", models.Directory{ID: 3, Enabled: true, LastScanSummary: finished(59 * time.Minute)}, false},
		{"disabled", models.Directory{ID: 4, LastScanSummary: finished(2 * time.Hour)}, false},
		{"deleted", models.Directory{ID: 5, Enabled: true, IsDelete: true}, false},
		{"recent unfinished attempt", models.Directory{ID: 6, Enabled: true, LastScanSummary: finished(3 * time.Hour)}, false},
	} {
		if tc.dir.ID == 6 {
			noteDirectoryScanAttempt(6, now.Add(-10*time.Minute))
		}
		if got := automaticScanDue(tc.dir, time.Hour, now); got != tc.want {
			t.Errorf("%s: due = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestAutomaticScansRunDueDirectoriesAndBackOff(t *testing.T) {
	resetAutomaticScanAttempts(t)
	deps := newTestDependencies()
	gdb, err := db.Open(filepath.Join(t.TempDir(), "scan.db"))
	if err != nil {
		t.Fatal(err)
	}
	deps.database = gdb
	deps.bindDatabase(t)
	t.Cleanup(func() {
		if sqlDB, err := gdb.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	ready := models.Directory{Path: t.TempDir(), Enabled: true}
	missing := models.Directory{Path: filepath.Join(t.TempDir(), "offline"), Enabled: true}
	disabled := models.Directory{Path: t.TempDir(), Enabled: true}
	for _, row := range []*models.Directory{&ready, &missing, &disabled} {
		if err := gdb.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := gdb.Model(&disabled).Update("enabled", false).Error; err != nil {
		t.Fatal(err)
	}
	finishedAt := func(dir models.Directory) int64 {
		t.Helper()
		var current models.Directory
		if err := gdb.First(&current, dir.ID).Error; err != nil {
			t.Fatal(err)
		}
		return current.LastScanSummary.FinishedAtUnixMS
	}
	ctx := context.Background()
	if settings, err := LoadAutoScanSettings(ctx); err != nil || settings != (AutoScanSettings{Enabled: true, IntervalMinutes: 60}) {
		t.Fatalf("default settings = %+v, %v", settings, err)
	}

	if err := deps.runDueAutomaticScans(ctx, time.Now()); err != nil {
		t.Fatal(err)
	}
	first := finishedAt(ready)
	if first == 0 {
		t.Fatal("due directory was not scanned")
	}
	if finishedAt(missing) != 0 || finishedAt(disabled) != 0 {
		t.Fatal("unavailable or disabled directory marked scanned")
	}
	if _, ok := automaticScanAttempts.Load(missing.ID); !ok {
		t.Fatal("unavailable directory attempt was not remembered")
	}

	// Neither the scanned nor the unavailable directory is retried before the interval.
	if err := deps.runDueAutomaticScans(ctx, time.Now().Add(30*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if finishedAt(ready) != first {
		t.Fatal("directory rescanned before the interval")
	}

	// A busy directory is skipped without being treated as attempted.
	_, finish, err := deps.acquireDirectoryScanSession(ctx, ready.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := deps.runDueAutomaticScans(ctx, time.Now().Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	finish()
	if finishedAt(ready) != first {
		t.Fatal("busy directory was scanned")
	}

	time.Sleep(5 * time.Millisecond)
	if err := deps.runDueAutomaticScans(ctx, time.Now().Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	second := finishedAt(ready)
	if second <= first {
		t.Fatal("directory was not rescanned after the interval")
	}

	if err := SaveAutoScanSettings(ctx, AutoScanSettings{Enabled: false, IntervalMinutes: 5}); err != nil {
		t.Fatal(err)
	}
	if err := deps.runDueAutomaticScans(ctx, time.Now().Add(24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if finishedAt(ready) != second {
		t.Fatal("disabled automatic sync still scanned")
	}
	if err := SaveAutoScanSettings(ctx, AutoScanSettings{Enabled: true, IntervalMinutes: 4}); err == nil {
		t.Fatal("too short interval accepted")
	}
}

func TestStoppingAScanDefersAutomaticRestart(t *testing.T) {
	resetAutomaticScanAttempts(t)
	deps := newTestDependencies()
	_, finish, err := deps.acquireDirectoryScanSession(context.Background(), 42)
	if err != nil {
		t.Fatal(err)
	}
	defer finish()
	if !deps.StopDirectoryScan(models.Directory{ID: 42}) {
		t.Fatal("scan was not stopped")
	}
	dir := models.Directory{ID: 42, Enabled: true}
	if automaticScanDue(dir, time.Hour, time.Now()) {
		t.Fatal("stopped scan restarts before the interval")
	}
	if !automaticScanDue(dir, time.Hour, time.Now().Add(61*time.Minute)) {
		t.Fatal("stopped scan never becomes due again")
	}
}

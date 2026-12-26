package directory

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"javboss/internal/common/logging"
	"javboss/internal/db"
	"javboss/internal/models"
)

const (
	autoScanEnabledConfigKey  = "directory_auto_scan_enabled"
	autoScanIntervalConfigKey = "directory_auto_scan_interval_minutes"

	DefaultAutoScanIntervalMinutes = 60
	MinAutoScanIntervalMinutes     = 5
	MaxAutoScanIntervalMinutes     = 24 * 60
)

// AutoScanSettings controls the periodic synchronization of every enabled directory.
type AutoScanSettings struct {
	Enabled         bool `json:"enabled"`
	IntervalMinutes int  `json:"interval_minutes"`
}

func (s AutoScanSettings) interval() time.Duration {
	return time.Duration(s.IntervalMinutes) * time.Minute
}

// ValidAutoScanInterval reports whether minutes is an accepted scan interval.
func ValidAutoScanInterval(minutes int) bool {
	return minutes >= MinAutoScanIntervalMinutes && minutes <= MaxAutoScanIntervalMinutes
}

// LoadAutoScanSettings reads the settings, falling back to defaults for
// missing or malformed values.
func LoadAutoScanSettings(ctx context.Context) (AutoScanSettings, error) {
	settings := AutoScanSettings{Enabled: true, IntervalMinutes: DefaultAutoScanIntervalMinutes}
	cfg, err := db.Default().ListConfig(ctx)
	if err != nil {
		return settings, err
	}
	if enabled, err := strconv.ParseBool(strings.TrimSpace(cfg[autoScanEnabledConfigKey])); err == nil {
		settings.Enabled = enabled
	}
	if minutes, err := strconv.Atoi(strings.TrimSpace(cfg[autoScanIntervalConfigKey])); err == nil && ValidAutoScanInterval(minutes) {
		settings.IntervalMinutes = minutes
	}
	return settings, nil
}

func SaveAutoScanSettings(ctx context.Context, settings AutoScanSettings) error {
	if !ValidAutoScanInterval(settings.IntervalMinutes) {
		return fmt.Errorf("invalid automatic scan interval")
	}
	return db.Default().UpsertConfig(ctx, map[string]string{
		autoScanEnabledConfigKey:  strconv.FormatBool(settings.Enabled),
		autoScanIntervalConfigKey: strconv.Itoa(settings.IntervalMinutes),
	})
}

// Attempts that do not finish a scan (stopped scans, unavailable directories)
// leave the stored completion time unchanged. Remember them so the scheduler
// waits a full interval instead of retrying on every poll.
var automaticScanAttempts sync.Map // directory ID -> time.Time

func noteDirectoryScanAttempt(id int64, at time.Time) {
	automaticScanAttempts.Store(id, at)
}

func automaticScanDue(dir models.Directory, interval time.Duration, now time.Time) bool {
	if dir.ID <= 0 || dir.IsDelete || !dir.Enabled {
		return false
	}
	last := time.UnixMilli(dir.LastScanSummary.FinishedAtUnixMS)
	if dir.LastScanSummary.FinishedAtUnixMS <= 0 {
		last = time.Time{}
	}
	if attempted, ok := automaticScanAttempts.Load(dir.ID); ok && attempted.(time.Time).After(last) {
		last = attempted.(time.Time)
	}
	return last.IsZero() || !now.Before(last.Add(interval))
}

// runDueAutomaticScans scans due directories one at a time. Directories busy
// with a manual scan, organization or settings change are left for a later poll.
func (m *Manager) runDueAutomaticScans(ctx context.Context, now time.Time) error {
	settings, err := LoadAutoScanSettings(ctx)
	if err != nil {
		return err
	}
	if !settings.Enabled {
		return nil
	}
	dirs, err := db.Default().ListDirectories(ctx)
	if err != nil {
		return err
	}
	for _, dir := range dirs {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !automaticScanDue(dir, settings.interval(), now) {
			continue
		}
		scanCtx, finish, err := m.acquireDirectoryScanSession(ctx, dir.ID)
		if errors.Is(err, ErrDirectoryScanInProgress) {
			continue
		}
		if err != nil {
			return err
		}
		// Existing metadata is not refreshed on a schedule; only new, changed and
		// removed files are synchronized.
		_, _, scanErr := m.runScan(scanCtx, dir, "automatic", true)
		finish()
		noteDirectoryScanAttempt(dir.ID, time.Now())
		if scanErr != nil && !errors.Is(scanErr, context.Canceled) {
			logging.Error("automatic directory scan failed: id=%d path=%s err=%v", dir.ID, dir.Path, scanErr)
		}
	}
	return nil
}

func (m *Manager) startAutomaticScanScheduler(ctx context.Context, poll time.Duration) {
	go func() {
		ticker := time.NewTicker(poll)
		defer ticker.Stop()
		for {
			if err := m.runDueAutomaticScans(ctx, time.Now()); err != nil && !errors.Is(err, context.Canceled) {
				logging.Error("automatic directory scan scheduler: %v", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
}

// StartAutomaticDirectoryScanScheduler checks for due directories immediately
// and then every poll interval until ctx is canceled.
func StartAutomaticDirectoryScanScheduler(ctx context.Context, poll time.Duration) {
	applicationTasks.Load().startAutomaticScanScheduler(ctx, poll)
}

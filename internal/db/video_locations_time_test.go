package db

import (
	"context"
	"strings"
	"testing"
	"time"

	"javboss/internal/models"
)

// A rename must store the file time with the same UTC offset as a scan, so the
// JAV list keeps the work in place instead of sorting it eight hours newer.
func TestVideoLocationTimesAreStoredInUTCForModifiedSort(t *testing.T) {
	deps := newTestDependencies()
	gdb := openTestDB(deps, t)
	ctx := context.Background()
	shanghai := time.FixedZone("UTC+8", 8*60*60)

	dir := models.Directory{Path: "/media/ltx"}
	if err := gdb.Create(&dir).Error; err != nil {
		t.Fatalf("create directory: %v", err)
	}
	renamedJav := models.Jav{Code: "SAME-238"}
	newerJav := models.Jav{Code: "JUR-987"}
	if err := gdb.Create(&[]*models.Jav{&renamedJav, &newerJav}).Error; err != nil {
		t.Fatalf("create javs: %v", err)
	}
	videos := []models.Video{{Fingerprint: "utc-renamed"}, {Fingerprint: "utc-newer"}}
	if err := gdb.Create(&videos).Error; err != nil {
		t.Fatalf("create videos: %v", err)
	}

	renamedAt := time.Date(2026, 12, 20, 13, 0, 0, 0, time.UTC)
	newerAt := renamedAt.Add(time.Hour)
	// Writers may pass local times; they must still be stored as UTC.
	renamed, err := deps.store.UpsertVideoLocation(ctx, videos[0].ID, dir.ID, "SAME-238.mp4", renamedAt.In(shanghai))
	if err != nil {
		t.Fatalf("create renamed location: %v", err)
	}
	newer, err := deps.store.UpsertVideoLocation(ctx, videos[1].ID, dir.ID, "JUR-987.mp4", newerAt)
	if err != nil {
		t.Fatalf("create newer location: %v", err)
	}
	for id, javID := range map[int64]int64{renamed.ID: renamedJav.ID, newer.ID: newerJav.ID} {
		if err := gdb.Model(&models.VideoLocation{}).Where("id = ?", id).Update("jav_id", javID).Error; err != nil {
			t.Fatalf("link location %d: %v", id, err)
		}
	}

	// Renaming keeps the file's modification time, reported here in local time.
	if _, err := deps.store.UpdateVideoLocationPath(ctx, renamed.ID, "SAME-238_LTX.mp4", renamedAt.In(shanghai)); err != nil {
		t.Fatalf("rename location: %v", err)
	}

	var stored []string
	if err := gdb.Raw("SELECT CAST(modified_at AS TEXT) FROM video_location ORDER BY id").Scan(&stored).Error; err != nil {
		t.Fatalf("read stored times: %v", err)
	}
	for _, value := range stored {
		if !strings.HasSuffix(value, "+00:00") {
			t.Fatalf("modified_at %q is not stored in UTC", value)
		}
	}

	items, _, err := deps.store.SearchJav(ctx, nil, nil, "", "modified", 10, 0, nil, nil)
	if err != nil {
		t.Fatalf("search jav: %v", err)
	}
	if len(items) != 2 || items[0].Code != "JUR-987" || items[1].Code != "SAME-238" {
		codes := make([]string, 0, len(items))
		for _, item := range items {
			codes = append(codes, item.Code)
		}
		t.Fatalf("modified sort = %v, want [JUR-987 SAME-238]", codes)
	}
}

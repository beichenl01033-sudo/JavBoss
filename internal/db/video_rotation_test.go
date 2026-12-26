package db

import (
	"context"
	"path/filepath"
	"testing"

	"javboss/internal/models"
)

func TestUpdateVideoRotationSurvivesRescans(t *testing.T) {
	conn, err := Open(filepath.Join(t.TempDir(), "rotation.db"))
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := conn.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	store := NewStore(conn)
	dir := models.Directory{Path: t.TempDir()}
	video := models.Video{Fingerprint: "rotation"}
	orphan := models.Video{Fingerprint: "rotation-orphan"}
	for _, row := range []any{&dir, &video, &orphan} {
		if err := conn.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := conn.Create(&models.VideoLocation{VideoID: video.ID, DirectoryID: dir.ID, RelativePath: "video.mp4", Filename: "video.mp4"}).Error; err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	for _, degrees := range []int{-90, 45, 360} {
		if _, err := store.UpdateVideoRotation(ctx, video.ID, degrees); err == nil {
			t.Fatalf("rotation %d accepted", degrees)
		}
	}
	if found, err := store.UpdateVideoRotation(ctx, orphan.ID, 90); err != nil || found {
		t.Fatalf("video without location: found=%v err=%v", found, err)
	}
	if found, err := store.UpdateVideoRotation(ctx, video.ID, 270); err != nil || !found {
		t.Fatalf("save rotation: found=%v err=%v", found, err)
	}
	// Scans save the struct they loaded earlier; that must not reset the angle.
	if err := store.SaveVideo(ctx, &video); err != nil {
		t.Fatal(err)
	}
	got, err := store.GetVideo(ctx, video.ID)
	if err != nil || got == nil {
		t.Fatal(got, err)
	}
	if got.Rotation != 270 {
		t.Fatalf("rotation = %d, want 270", got.Rotation)
	}
}

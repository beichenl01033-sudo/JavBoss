package db

import (
	"context"
	"fmt"

	"javboss/internal/models"
)

// ValidVideoRotation reports whether degrees is a supported clockwise rotation.
func ValidVideoRotation(degrees int) bool {
	return degrees == 0 || degrees == 90 || degrees == 180 || degrees == 270
}

// UpdateVideoRotation stores the clockwise picture rotation for a video. It
// reports false when the video has no active location.
func (store *Store) UpdateVideoRotation(ctx context.Context, videoID int64, degrees int) (bool, error) {
	if !ValidVideoRotation(degrees) {
		return false, fmt.Errorf("invalid video rotation")
	}
	result := store.conn.WithContext(ctx).Model(&models.Video{}).
		Where("id = ?", videoID).
		Where("EXISTS (?)", store.activeVideoLocationSubquery(ctx)).
		Update("rotation", degrees)
	if result.Error != nil {
		return false, fmt.Errorf("update video rotation: %w", result.Error)
	}
	return result.RowsAffected > 0, nil
}

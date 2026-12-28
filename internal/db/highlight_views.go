package db

import (
	"context"
	"time"

	"javboss/internal/models"
)

// HighlightViewStat summarises the views of one highlight.
type HighlightViewStat struct {
	VideoID       int64     `json:"video_id"`
	HighlightTime float64   `json:"time"`
	Count         int64     `json:"count"`
	LastViewedAt  time.Time `json:"last_viewed_at"`
}

// RecordHighlightView stores one view of the highlight at time in a video.
func (store *Store) RecordHighlightView(ctx context.Context, videoID int64, highlightTime float64, mode string, at time.Time) error {
	return store.conn.WithContext(ctx).Create(&models.HighlightView{
		VideoID:       videoID,
		HighlightTime: highlightTime,
		Mode:          mode,
		ViewedAt:      at.UTC(),
	}).Error
}

// HighlightViewStats returns per-highlight view counts, for the given videos or
// for every video when videoIDs is empty.
func (store *Store) HighlightViewStats(ctx context.Context, videoIDs ...int64) ([]HighlightViewStat, error) {
	query := store.conn.WithContext(ctx).Model(&models.HighlightView{}).
		Select("video_id, highlight_time, COUNT(*) AS count, MAX(viewed_at) AS last_viewed_at").
		Group("video_id, highlight_time")
	if len(videoIDs) > 0 {
		query = query.Where("video_id IN ?", videoIDs)
	}
	var rows []struct {
		VideoID       int64
		HighlightTime float64
		Count         int64
		LastViewedAt  string
	}
	if err := query.Scan(&rows).Error; err != nil {
		return nil, err
	}
	stats := make([]HighlightViewStat, 0, len(rows))
	for _, row := range rows {
		stats = append(stats, HighlightViewStat{
			VideoID:       row.VideoID,
			HighlightTime: row.HighlightTime,
			Count:         row.Count,
			LastViewedAt:  parseSQLiteTime(row.LastViewedAt),
		})
	}
	return stats, nil
}

// MAX() over a datetime column returns SQLite's text form rather than a time.
func parseSQLiteTime(value string) time.Time {
	for _, layout := range []string{"2006-01-02 15:04:05.999999999-07:00", "2006-01-02 15:04:05.999999999", time.RFC3339Nano} {
		if parsed, err := time.Parse(layout, value); err == nil {
			return parsed.UTC()
		}
	}
	return time.Time{}
}

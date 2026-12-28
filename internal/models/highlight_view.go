package models

import "time"

// HighlightView records one viewing of a saved highlight: a highlight playlist
// entry that played for at least the view threshold. Highlights live in sidecar
// files keyed by video and time, so a view is keyed the same way.
type HighlightView struct {
	ID            int64   `json:"id" gorm:"primaryKey"`
	VideoID       int64   `json:"video_id" gorm:"not null;index:idx_highlight_view_video_time,priority:1"`
	HighlightTime float64 `json:"highlight_time" gorm:"not null;index:idx_highlight_view_video_time,priority:2"`
	// Mode is "single" for one player window or "grid" for the four-window grid.
	Mode     string    `json:"mode" gorm:"not null"`
	ViewedAt time.Time `json:"viewed_at" gorm:"not null;index"`

	Video Video `json:"-" gorm:"foreignKey:VideoID;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE"`
}

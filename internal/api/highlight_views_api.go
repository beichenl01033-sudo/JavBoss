package api

import (
	"cmp"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	dbpkg "javboss/internal/db"
	"javboss/internal/video/highlights"
)

// highlightViewEntry is one saved highlight with its view statistics.
type highlightViewEntry struct {
	Video        highlightViewVideo `json:"video"`
	Time         float64            `json:"time"`
	Label        string             `json:"label"`
	Number       int                `json:"number"`
	Count        int64              `json:"count"`
	LastViewedAt *time.Time         `json:"last_viewed_at"`
}

type highlightViewVideo struct {
	ID          int64  `json:"id"`
	LocationID  int64  `json:"location_id"`
	Filename    string `json:"filename"`
	DurationSec int64  `json:"duration_sec"`
}

type highlightViewKey struct {
	videoID int64
	time    float64
}

// viewStatsFor returns the views of one video's current marks, in mark order.
// Views of marks that were moved or deleted are left out.
func viewStatsFor(stats []dbpkg.HighlightViewStat, items []highlights.Item) []dbpkg.HighlightViewStat {
	byTime := make(map[float64]dbpkg.HighlightViewStat, len(stats))
	for _, stat := range stats {
		byTime[stat.HighlightTime] = stat
	}
	views := make([]dbpkg.HighlightViewStat, 0, len(items))
	for _, item := range items {
		if stat, ok := byTime[item.Time]; ok {
			views = append(views, stat)
		}
	}
	return views
}

// highlightDocumentWithViews adds per-mark view statistics to a highlight document.
func highlightDocumentWithViews(c *gin.Context, videoID int64, doc highlights.Document) (gin.H, bool) {
	stats, err := dbpkg.Default().HighlightViewStats(c.Request.Context(), videoID)
	if err != nil {
		respondLocalizedError(c, http.StatusInternalServerError, "读取亮点观看次数失败", "Failed to load highlight views")
		return nil, false
	}
	return gin.H{"version": doc.Version, "items": doc.Items, "revision": doc.Revision, "views": viewStatsFor(stats, doc.Items)}, true
}

// GET /highlights/views ranks every saved highlight in the library by views.
// order=most (default) lists viewed highlights by count, least lists them by
// ascending count, never lists highlights that have not been viewed. The summary
// always covers the whole library.
func listHighlightViews(c *gin.Context) {
	order := c.DefaultQuery("order", "most")
	if order != "most" && order != "least" && order != "never" {
		respondLocalizedError(c, http.StatusBadRequest, "排序方式无效", "Invalid order")
		return
	}
	limit, err := strconv.Atoi(c.DefaultQuery("limit", "24"))
	if err != nil || limit < 1 || limit > 200 {
		respondLocalizedError(c, http.StatusBadRequest, "数量参数无效", "Invalid limit")
		return
	}
	offset, err := strconv.Atoi(c.DefaultQuery("offset", "0"))
	if err != nil || offset < 0 {
		respondLocalizedError(c, http.StatusBadRequest, "偏移参数无效", "Invalid offset")
		return
	}
	if !syncHighlightIndex(c, false) {
		return
	}
	ctx := c.Request.Context()
	counts, err := dbpkg.Default().VideoHighlightCounts(ctx)
	if err != nil {
		respondLocalizedError(c, http.StatusInternalServerError, "加载亮点失败", "Failed to load highlights")
		return
	}
	stats, err := dbpkg.Default().HighlightViewStats(ctx)
	if err != nil {
		respondLocalizedError(c, http.StatusInternalServerError, "读取亮点观看次数失败", "Failed to load highlight views")
		return
	}
	byKey := make(map[highlightViewKey]dbpkg.HighlightViewStat, len(stats))
	for _, stat := range stats {
		byKey[highlightViewKey{stat.VideoID, stat.HighlightTime}] = stat
	}

	var entries []highlightViewEntry
	var totalViews int64
	viewed := 0
	dataDir := highlightDataDir()
	for videoID := range counts {
		doc, err := highlights.Read(highlights.Path(dataDir, videoID))
		if err != nil {
			continue
		}
		for index, item := range doc.Items {
			entry := highlightViewEntry{Video: highlightViewVideo{ID: videoID}, Time: item.Time, Label: strings.TrimSpace(item.Label), Number: index + 1}
			if stat, ok := byKey[highlightViewKey{videoID, item.Time}]; ok {
				entry.Count = stat.Count
				last := stat.LastViewedAt
				entry.LastViewedAt = &last
				totalViews += stat.Count
				viewed++
			}
			entries = append(entries, entry)
		}
	}
	summary := gin.H{"total_views": totalViews, "viewed_highlights": viewed, "total_highlights": len(entries)}

	filtered := entries[:0]
	for _, entry := range entries {
		if (order == "never") == (entry.Count == 0) {
			filtered = append(filtered, entry)
		}
	}
	byVideoAndTime := func(a, b highlightViewEntry) int {
		return cmp.Or(cmp.Compare(a.Video.ID, b.Video.ID), cmp.Compare(a.Time, b.Time))
	}
	slices.SortFunc(filtered, func(a, b highlightViewEntry) int {
		switch order {
		case "most":
			return cmp.Or(cmp.Compare(b.Count, a.Count), b.LastViewedAt.Compare(*a.LastViewedAt), byVideoAndTime(a, b))
		case "least":
			return cmp.Or(cmp.Compare(a.Count, b.Count), a.LastViewedAt.Compare(*b.LastViewedAt), byVideoAndTime(a, b))
		default:
			return byVideoAndTime(a, b)
		}
	})
	total := len(filtered)
	page := filtered[min(offset, total):min(offset+limit, total)]
	for i := range page {
		fillHighlightViewVideo(c, &page[i].Video)
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"summary": summary, "items": page, "total": total})
}

func fillHighlightViewVideo(c *gin.Context, video *highlightViewVideo) {
	if record, err := dbpkg.Default().GetVideo(c.Request.Context(), video.ID); err == nil && record != nil {
		video.DurationSec = record.DurationSec
	}
	if location, err := dbpkg.Default().GetPrimaryVideoLocation(c.Request.Context(), video.ID); err == nil && location != nil {
		video.LocationID = location.ID
		video.Filename = location.Filename
	}
}

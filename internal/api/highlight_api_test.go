package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"javboss/internal/common"
	dbpkg "javboss/internal/db"
	"javboss/internal/models"
	"javboss/internal/mpv"
	"javboss/internal/video/highlights"
)

func TestHighlightAPIAndQueuePreserveTimeZeroAndSidecars(t *testing.T) {
	t.Setenv("JAVBOSS_CONTAINER", "false")
	root := t.TempDir()
	database, err := dbpkg.Open(filepath.Join(root, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	deps := newTestDependencies()
	deps.database, deps.config = database, &common.Config{DatabasePath: filepath.Join(root, "test.db")}
	deps.bindDatabase(t)
	previousPlay, previousGrid := playMPVPlaylistFrom, playMPVGrid
	t.Cleanup(func() {
		playMPVPlaylistFrom, playMPVGrid = previousPlay, previousGrid
		sqlDB, _ := database.DB()
		_ = sqlDB.Close()
	})
	dir := models.Directory{Path: root}
	video := models.Video{Fingerprint: "highlight-api", DurationSec: 100}
	for _, value := range []any{&dir, &video} {
		if err := database.Create(value).Error; err != nil {
			t.Fatal(err)
		}
	}
	location, err := dbpkg.Default().UpsertVideoLocation(context.Background(), video.ID, dir.ID, "movie.mp4", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	media := filepath.Join(root, "movie.mp4")
	if err := os.WriteFile(media, []byte("original video"), 0600); err != nil {
		t.Fatal(err)
	}
	path := highlights.Path(root, video.ID)
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(`{"version":1,"items":[{"time":0,"label":"zero"},{"time":20,"label":"twenty"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.GET("/videos", listVideos)
	router.GET("/videos/:id/highlights", getVideoHighlights)
	router.PATCH("/videos/:id/highlights", editVideoHighlight)
	router.POST("/videos/playlist", playVideoPlaylist)
	router.GET("/highlights/views", listHighlightViews)
	request := func(method, url string, body any, status int) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(method, url, strings.NewReader(string(raw)))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "127.0.0.1:1234"
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s => %d %s", method, url, w.Code, w.Body.String())
		}
		return w
	}
	url := "/videos/" + strconv.FormatInt(video.ID, 10) + "/highlights"
	get := request("GET", url, nil, 200)
	var doc highlights.Document
	if err := json.Unmarshal(get.Body.Bytes(), &doc); err != nil {
		t.Fatal(err)
	}
	list := request("GET", "/videos?highlight_only=1&limit=1", nil, 200)
	var payload struct {
		Total int
		Items []models.Video
	}
	if err := json.Unmarshal(list.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Total != 1 || len(payload.Items) != 1 || payload.Items[0].HighlightCount != 2 {
		t.Fatalf("filtered list: %+v", payload)
	}
	var played []mpv.PlaylistItem
	playedStart := -1
	playMPVPlaylistFrom = func(items []mpv.PlaylistItem, index int) error { played, playedStart = items, index; return nil }
	zero := 0.0
	queue := videoPlaylistRequest{Player: "mpv", HighlightMode: true, LeadSeconds: 5, PreviewSeconds: 30, Items: []videoPlaylistItemRequest{{VideoID: video.ID, LocationID: location.ID, HighlightTime: &zero}}}
	request("POST", "/videos/playlist", queue, 200)
	if len(played) != 2 || playedStart != 0 || !played[0].Options.HighlightMode || played[0].Options.StartTimeSec != 0 || played[0].Options.HighlightPreviewSeconds != 30 {
		t.Fatalf("zero start lost: %+v", played)
	}
	for _, item := range played {
		if item.Cover == nil || item.Options.ResolveSubtitle == nil || item.Options.SaveSubtitleOffset == nil || item.Options.SaveSubtitleSelection == nil {
			t.Fatal("highlight playback lost artwork or subtitle callbacks")
		}
	}
	if played[1].Path != played[0].Path || played[1].Options.StartTimeSec != 15 || played[1].Highlight.Time != 20 || played[1].Highlight.Number != 2 || played[1].Title != "movie.mp4 - twenty · 0:20" {
		t.Fatalf("points not expanded distinctly: %+v", played)
	}
	twenty := 20.0
	queue.Items[0].HighlightTime = &twenty
	request("POST", "/videos/playlist", queue, 200)
	if playedStart != 1 || len(played) != 2 {
		t.Fatalf("selected point did not preserve preceding entries: start=%d items=%d", playedStart, len(played))
	}
	// The grid layout receives the same expanded highlights and start entry.
	var gridItems []mpv.PlaylistItem
	gridStart := -1
	playMPVGrid = func(items []mpv.PlaylistItem, index int) (int, error) {
		gridItems, gridStart = items, index
		return min(4, len(items)), nil
	}
	played = nil
	queue.Layout = "grid"
	gridResponse := request("POST", "/videos/playlist", queue, 200)
	if played != nil || gridStart != 1 || len(gridItems) != 2 || gridItems[1].Highlight.Time != 20 || !strings.Contains(gridResponse.Body.String(), `"tiles":2`) {
		t.Fatalf("grid playback: start=%d items=%d body=%s", gridStart, len(gridItems), gridResponse.Body)
	}
	queue.Layout = "mosaic"
	request("POST", "/videos/playlist", queue, 400)
	queue.Layout, queue.Player = "grid", "system"
	request("POST", "/videos/playlist", queue, 400)
	queue.Layout, queue.Player = "", "mpv"
	// The input start index selects a video, not its expanded point offset.
	other := models.Video{Fingerprint: "highlight-api-other"}
	if err := database.Create(&other).Error; err != nil {
		t.Fatal(err)
	}
	otherLocation, err := dbpkg.Default().UpsertVideoLocation(context.Background(), other.ID, dir.ID, "other.mp4", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "other.mp4"), []byte("other video"), 0600); err != nil {
		t.Fatal(err)
	}
	otherPath := highlights.Path(root, other.ID)
	if err := os.MkdirAll(filepath.Dir(otherPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(otherPath, []byte(`{"version":1,"items":[{"time":10,"label":""}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	queue.Items = append(queue.Items, videoPlaylistItemRequest{VideoID: other.ID, LocationID: otherLocation.ID})
	queue.StartIndex = 1
	result := request("POST", "/videos/playlist", queue, 200)
	if len(played) != 3 || playedStart != 2 || played[2].Highlight.VideoID != other.ID || played[2].Highlight.Label != "亮点 1" {
		t.Fatalf("video start expansion: start=%d items=%+v", playedStart, played)
	}
	var counts struct {
		Count      int `json:"count"`
		VideoCount int `json:"video_count"`
	}
	if err := json.Unmarshal(result.Body.Bytes(), &counts); err != nil || counts.Count != 3 || counts.VideoCount != 2 {
		t.Fatalf("queue counts: %+v %v", counts, err)
	}

	// A highlight queue counts one play per video, not one per mark.
	playCount := func(id int64) int64 {
		var row models.Video
		if err := database.First(&row, id).Error; err != nil {
			t.Fatal(err)
		}
		return row.PlayCount
	}
	movieBefore, otherBefore := playCount(video.ID), playCount(other.ID)
	for _, item := range played {
		item.OnStarted()
	}
	if playCount(video.ID) != movieBefore+1 || playCount(other.ID) != otherBefore+1 {
		t.Fatalf("highlight queue play counts: movie %d->%d other %d->%d", movieBefore, playCount(video.ID), otherBefore, playCount(other.ID))
	}

	// Views are recorded per mark with the playback mode.
	played[0].OnViewed()
	played[0].OnViewed()
	gridItems[1].OnViewed()
	var modes []string
	if err := database.Model(&models.HighlightView{}).Order("id").Pluck("mode", &modes).Error; err != nil || strings.Join(modes, ",") != "single,single,grid" {
		t.Fatalf("view modes = %v, %v", modes, err)
	}
	var withViews struct {
		Items []highlights.Item
		Views []dbpkg.HighlightViewStat
	}
	if err := json.Unmarshal(request("GET", url, nil, 200).Body.Bytes(), &withViews); err != nil || len(withViews.Items) != 2 ||
		len(withViews.Views) != 2 || withViews.Views[0].HighlightTime != 0 || withViews.Views[0].Count != 2 || withViews.Views[1].Count != 1 {
		t.Fatalf("highlights with views: %+v %v", withViews, err)
	}
	type rankingRow struct {
		Video struct {
			ID         int64  `json:"id"`
			LocationID int64  `json:"location_id"`
			Filename   string `json:"filename"`
		} `json:"video"`
		Time  float64 `json:"time"`
		Label string  `json:"label"`
		Count int64   `json:"count"`
	}
	ranking := func(order string) (summary map[string]int, rows []rankingRow, total int) {
		t.Helper()
		var body struct {
			Summary map[string]int `json:"summary"`
			Items   []rankingRow   `json:"items"`
			Total   int            `json:"total"`
		}
		if err := json.Unmarshal(request("GET", "/highlights/views?order="+order, nil, 200).Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body.Summary, body.Items, body.Total
	}
	// The other video's sidecar was written directly; index it like an MPV save would.
	if err := dbpkg.Default().SyncVideoHighlights(context.Background(), root, true); err != nil {
		t.Fatal(err)
	}
	summary, most, total := ranking("most")
	if summary["total_views"] != 3 || summary["viewed_highlights"] != 2 || summary["total_highlights"] != 3 || total != 2 ||
		most[0].Time != 0 || most[0].Count != 2 || most[1].Time != 20 || most[0].Video.Filename != "movie.mp4" || most[0].Video.LocationID != location.ID {
		t.Fatalf("most viewed: %+v %+v total=%d", summary, most, total)
	}
	if _, least, _ := ranking("least"); len(least) != 2 || least[0].Time != 20 || least[1].Time != 0 {
		t.Fatalf("least viewed: %+v", least)
	}
	if _, never, _ := ranking("never"); len(never) != 1 || never[0].Video.ID != other.ID || never[0].Time != 10 || never[0].Count != 0 {
		t.Fatalf("never viewed: %+v", never)
	}
	request("GET", "/highlights/views?order=random", nil, http.StatusBadRequest)
	queue.Items, queue.StartIndex = queue.Items[:1], 0
	queue.HighlightMode = false
	request("POST", "/videos/playlist", queue, 200)
	if len(played) != 1 || played[0].Highlight != nil || played[0].Title != "movie.mp4" {
		t.Fatal("ordinary playback was expanded")
	}
	queue.HighlightMode = true
	badTime := 99.0
	queue.Items[0].HighlightTime = &badTime
	request("POST", "/videos/playlist", queue, http.StatusConflict)
	queue.Items[0].HighlightTime = nil
	queue.Player = "system"
	request("POST", "/videos/playlist", queue, http.StatusBadRequest)
	request("PATCH", url, map[string]any{"time": 0, "label": "new name", "revision": doc.Revision}, 200)
	request("PATCH", url, map[string]any{"time": 0, "label": nil, "revision": doc.Revision}, http.StatusConflict)
	fresh, err := highlights.Read(path)
	if err != nil {
		t.Fatal(err)
	}
	request("PATCH", url, map[string]any{"time": 0, "label": nil, "revision": fresh.Revision}, 200)
	if raw, err := os.ReadFile(media); err != nil || string(raw) != "original video" {
		t.Fatal("editing a highlight modified source media")
	}
}

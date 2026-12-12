package api

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
	"javboss/internal/common"
	dbpkg "javboss/internal/db"
	"javboss/internal/jav/scrape/metadata"
	"javboss/internal/ltxcatalog"
	"javboss/internal/models"
	"javboss/internal/video/highlights"
)

func TestJavTagOptionsPreservePersonalDirectoryLtxAndHighlightScope(t *testing.T) {
	deps := newTestDependencies()
	deps.config = &common.Config{DatabasePath: filepath.Join(t.TempDir(), "data.db")}
	testAuthService(deps, t)
	for _, row := range []any{
		&models.Directory{ID: 1, Path: t.TempDir()},
		&models.Directory{ID: 2, Path: t.TempDir()},
	} {
		if err := deps.database.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	for i, name := range []string{"clips/ABC-001_LTX.mp4", "clips/ABC-002.mp4", "other/ABC-003_LTX.mp4", "clips/ABC-004_LTX.mp4"} {
		id := int64(i + 1)
		directoryID := int64(1)
		if id == 4 {
			directoryID = 2
		}
		for _, row := range []any{
			&models.Jav{ID: id, Code: fmt.Sprintf("ABC-%03d", id)},
			&models.Video{ID: id, Fingerprint: fmt.Sprintf("personal-tag-%d", id)},
			&models.VideoLocation{ID: id, VideoID: id, DirectoryID: directoryID, RelativePath: name, Filename: filepath.Base(name), JavID: &id},
			&models.JavTag{ID: id, Name: fmt.Sprintf("Tag %d", id), IsUser: true},
			&models.JavTagMap{JavID: id, JavTagID: id, Provider: int(metadata.ProviderUser)},
			&models.Tag{ID: id, Name: fmt.Sprintf("Video tag %d", id)},
			&models.VideoTag{VideoID: id, TagID: id},
		} {
			if err := deps.database.Create(row).Error; err != nil {
				t.Fatal(err)
			}
		}
		if id != 2 {
			path := highlights.Path(highlightDataDir(), id)
			if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(`{"version":1,"items":[{"time":0,"label":"start"}]}`), 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	router := gin.New()
	router.GET("/jav", searchJav)
	router.GET("/videos", listVideos)
	router.GET("/jav/tag-options", listJavTagFilterOptions)
	request := func(path string, body any, status int) {
		t.Helper()
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != status {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		if body != nil {
			if err := json.Unmarshal(w.Body.Bytes(), body); err != nil {
				t.Fatal(err)
			}
		}
	}
	request("/jav/tag-options?ltx_catalog=confirmed", nil, 409)
	snapshot := ltxcatalog.Snapshot{Source: ltxcatalog.Source, Complete: true, Total: 3, Confirmed: 2, Pending: 1,
		Items: []ltxcatalog.Item{{Code: "ABC-001"}, {Code: "ABC-003", Pending: true}, {Code: "ABC-004"}}}
	if _, err := ltxcatalog.Save(highlightDataDir(), snapshot, false); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		query string
		want  int64
	}{
		{"directory_id=1&subdirectory=clips&ltx_local=with&highlight_only=1", 1},
		{"directory_id=1&subdirectory=clips&ltx_local=without&highlight_only=0", 2},
		{"directory_id=1&subdirectory=other&ltx_catalog=pending", 3},
		{"directory_id=2&subdirectory=clips&ltx_catalog=confirmed", 4},
		{"directory_id=1&subdirectory=clips&ltx_catalog=not_found", 2},
		{"directory_id=1&subdirectory=clips&ltx_local=with&highlight_only=1&sort=random&seed=42&limit=1", 1},
	} {
		t.Run(tc.query, func(t *testing.T) {
			var list struct {
				Items []models.Jav `json:"items"`
			}
			request("/jav?"+tc.query, &list, 200)
			if len(list.Items) != 1 || list.Items[0].ID != tc.want {
				t.Fatalf("list scope: %+v", list.Items)
			}
			var tags []dbpkg.JavTagCount
			request("/jav/tag-options?"+tc.query, &tags, 200)
			if len(tags) != 4 {
				t.Fatalf("tag catalogue size: %d", len(tags))
			}
			for _, tag := range tags {
				want := int64(0)
				if tag.ID == tc.want {
					want = 1
				}
				if tag.Count != want {
					t.Fatalf("tag %d count %d, want %d", tag.ID, tag.Count, want)
				}
			}
			var videos struct {
				Items []models.Video `json:"items"`
				Total int64          `json:"total"`
			}
			request(fmt.Sprintf("/videos?%s&tag_ids=%d", tc.query, tc.want), &videos, 200)
			if videos.Total != 1 || len(videos.Items) != 1 || videos.Items[0].ID != tc.want {
				t.Fatalf("video tag and personal filter intersection: %+v", videos)
			}
			other := tc.want%4 + 1
			request(fmt.Sprintf("/videos?%s&tag_ids=%d", tc.query, other), &videos, 200)
			if videos.Total != 0 || len(videos.Items) != 0 {
				t.Fatalf("video tag filter escaped personal scope: %+v", videos)
			}
		})
	}
}

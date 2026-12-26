package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"javboss/internal/common"
	dbpkg "javboss/internal/db"
	"javboss/internal/models"
)

func TestVideoRotationEndpointAndMPVSaver(t *testing.T) {
	root := t.TempDir()
	deps := newTestDependencies()
	database, err := dbpkg.Open(filepath.Join(root, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sql, _ := database.DB(); sql.Close() })
	deps.database = database
	deps.config = &common.Config{DatabasePath: filepath.Join(root, "test.db")}
	deps.bindDatabase(t)
	dir := models.Directory{Path: root}
	video := models.Video{Fingerprint: "rotation"}
	for _, row := range []any{&dir, &video} {
		if err := database.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := database.Create(&models.VideoLocation{VideoID: video.ID, DirectoryID: dir.ID, RelativePath: "a.mp4", Filename: "a.mp4"}).Error; err != nil {
		t.Fatal(err)
	}
	router := gin.New()
	router.PATCH("/videos/:id/rotation", updateVideoRotation)
	router.GET("/videos/:id", getVideo)
	call := func(method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s %s: %d %s", method, path, body, w.Code, w.Body.String())
		}
		return w
	}
	path := fmt.Sprintf("/videos/%d/rotation", video.ID)
	for _, body := range []string{`{}`, `{"rotation":45}`, `{"rotation":-90}`, `{"rotation":"90"}`, `bad`} {
		call("PATCH", path, body, 400)
	}
	call("PATCH", "/videos/0/rotation", `{"rotation":90}`, 400)
	call("PATCH", fmt.Sprintf("/videos/%d/rotation", video.ID+100), `{"rotation":90}`, 404)
	if w := call("PATCH", path, `{"rotation":270}`, 200); strings.TrimSpace(w.Body.String()) != `{"rotation":270}` {
		t.Fatalf("response = %s", w.Body.String())
	}
	var detail struct {
		Rotation int `json:"rotation"`
	}
	if err := json.Unmarshal(call("GET", fmt.Sprintf("/videos/%d", video.ID), "", 200).Body.Bytes(), &detail); err != nil || detail.Rotation != 270 {
		t.Fatalf("video detail rotation = %d, %v", detail.Rotation, err)
	}
	if got := storedVideoRotation(context.Background(), video.ID); got != 270 {
		t.Fatalf("stored rotation = %d", got)
	}
	if err := localVideoRotationSaver(video.ID)(context.Background(), 90); err != nil {
		t.Fatal(err)
	}
	if got := storedVideoRotation(context.Background(), video.ID); got != 90 {
		t.Fatalf("MPV saved rotation = %d", got)
	}
	if localVideoRotationSaver(0) != nil || storedVideoRotation(context.Background(), 0) != 0 {
		t.Fatal("unknown video must not save or load a rotation")
	}
}

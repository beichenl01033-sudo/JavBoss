package api

import (
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"javboss/internal/common"
	dbpkg "javboss/internal/db"
)

func TestDirectoryAutoScanSettingsEndpoint(t *testing.T) {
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
	router := gin.New()
	router.GET("/directories/auto-scan", directoryAutoScanSettings)
	router.PATCH("/directories/auto-scan", directoryAutoScanSettings)
	router.PATCH("/directories/:id", func(c *gin.Context) { c.String(299, c.Param("id")) })
	call := func(method, body string, status int) string {
		t.Helper()
		r := httptest.NewRequest(method, "/directories/auto-scan", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: %d %s", method, body, w.Code, w.Body.String())
		}
		return strings.TrimSpace(w.Body.String())
	}
	if got := call("GET", "", 200); got != `{"enabled":true,"interval_minutes":60}` {
		t.Fatalf("defaults = %s", got)
	}
	for _, body := range []string{`{}`, `{"enabled":true}`, `{"interval_minutes":30}`, `{"enabled":true,"interval_minutes":4}`, `{"enabled":true,"interval_minutes":1441}`, `bad`} {
		call("PATCH", body, 400)
	}
	if got := call("PATCH", `{"enabled":false,"interval_minutes":30}`, 200); got != `{"enabled":false,"interval_minutes":30}` {
		t.Fatalf("saved = %s", got)
	}
	if got := call("GET", "", 200); got != `{"enabled":false,"interval_minutes":30}` {
		t.Fatalf("reloaded = %s", got)
	}
}

package api

import (
	"errors"
	"github.com/gin-gonic/gin"
	"javboss/internal/ltxcatalog"
	"net/http"
)

// GET /ltx/catalog returns only the last complete catalogue and its refresh time.
// GET /extension/ltx/catalog returns the same data to the extension so it can
// merge an incremental scan into the previous cache.
func getLtxCatalog(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	s, err := ltxcatalog.Load(highlightDataDir())
	if err != nil {
		respondLocalizedError(c, 500, "读取 LTX 目录缓存失败", "Failed to read LTX catalogue")
		return
	}
	c.JSON(200, s)
}

type ltxCatalogImport struct {
	ltxcatalog.Snapshot
	// Mode is "full" (default) or "incremental".
	Mode string `json:"mode"`
}

// POST /extension/ltx/catalog imports a complete public index. No media URLs,
// local paths or client supplied cache timestamps are accepted or persisted.
func importLtxCatalog(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, ltxcatalog.MaxBytes)
	var req ltxCatalogImport
	if err := c.ShouldBindJSON(&req); err != nil || (req.Mode != "" && req.Mode != "full" && req.Mode != "incremental") || ltxcatalog.Validate(req.Snapshot) != nil {
		respondLocalizedError(c, 400, "LTX 目录不完整或条目重复，保留原缓存", "Incomplete or duplicate LTX catalogue; previous cache retained")
		return
	}
	saved, err := ltxcatalog.Save(highlightDataDir(), req.Snapshot, req.Mode == "incremental")
	if errors.Is(err, ltxcatalog.ErrNoFullSnapshot) {
		respondLocalizedError(c, 409, "JavBoss 中还没有完整目录，请先完整同步", "No complete LTX catalogue yet; run a full sync first")
		return
	}
	if err != nil {
		respondLocalizedError(c, 500, "保存 LTX 目录失败，保留原缓存", "Failed to save LTX catalogue; previous cache retained")
		return
	}
	c.JSON(200, gin.H{"total": saved.Total, "updated_at": saved.UpdatedAt, "full_synced_at": saved.FullSyncedAt})
}

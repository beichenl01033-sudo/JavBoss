package api

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"javboss/internal/common/logging"
	"javboss/internal/directory"
)

// GET/PATCH /directories/auto-scan reads or replaces
// {enabled: bool, interval_minutes: 5..1440}. Automatic scans synchronize new,
// changed and removed files without refreshing existing metadata.
func directoryAutoScanSettings(c *gin.Context) {
	if c.Request.Method == http.MethodPatch {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1024)
		var req struct {
			Enabled         *bool `json:"enabled"`
			IntervalMinutes *int  `json:"interval_minutes"`
		}
		if c.ShouldBindJSON(&req) != nil || req.Enabled == nil || req.IntervalMinutes == nil || !directory.ValidAutoScanInterval(*req.IntervalMinutes) {
			respondLocalizedError(c, http.StatusBadRequest, "自动同步设置无效，间隔须在 5 到 1440 分钟之间", "Invalid automatic sync settings; the interval must be 5 to 1440 minutes")
			return
		}
		if err := directory.SaveAutoScanSettings(c.Request.Context(), directory.AutoScanSettings{Enabled: *req.Enabled, IntervalMinutes: *req.IntervalMinutes}); err != nil {
			logging.Error("save automatic directory scan settings: %v", err)
			respondLocalizedError(c, http.StatusInternalServerError, "保存自动同步设置失败", "Failed to save automatic sync settings")
			return
		}
	}
	settings, err := directory.LoadAutoScanSettings(c.Request.Context())
	if err != nil {
		logging.Error("load automatic directory scan settings: %v", err)
		respondLocalizedError(c, http.StatusInternalServerError, "加载自动同步设置失败", "Failed to load automatic sync settings")
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, settings)
}

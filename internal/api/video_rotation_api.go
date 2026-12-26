package api

import (
	"context"
	"fmt"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"javboss/internal/common/logging"
	dbpkg "javboss/internal/db"
	"javboss/internal/mpv"
)

// PATCH /videos/:id/rotation stores {rotation: 0|90|180|270}, the clockwise
// picture rotation shared by the browser player and MPV.
func updateVideoRotation(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		respondLocalizedError(c, http.StatusBadRequest, "视频 ID 无效", "Invalid video ID")
		return
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1024)
	var req struct {
		Rotation *int `json:"rotation"`
	}
	if c.ShouldBindJSON(&req) != nil || req.Rotation == nil || !dbpkg.ValidVideoRotation(*req.Rotation) {
		respondLocalizedError(c, http.StatusBadRequest, "旋转角度无效，只能是 0、90、180 或 270", "Invalid rotation; use 0, 90, 180 or 270")
		return
	}
	found, err := dbpkg.Default().UpdateVideoRotation(c.Request.Context(), id, *req.Rotation)
	if err != nil {
		respondLocalizedError(c, http.StatusInternalServerError, "保存画面旋转失败", "Failed to save rotation")
		return
	}
	if !found {
		respondLocalizedError(c, http.StatusNotFound, "视频不存在", "Video not found")
		return
	}
	c.JSON(http.StatusOK, gin.H{"rotation": *req.Rotation})
}

func localVideoRotationSaver(videoID int64) mpv.RotationSaver {
	if videoID <= 0 {
		return nil
	}
	return func(ctx context.Context, degrees int) error {
		found, err := dbpkg.Default().UpdateVideoRotation(ctx, videoID, degrees)
		if err != nil {
			return err
		}
		if !found {
			return fmt.Errorf("video %d not found", videoID)
		}
		return nil
	}
}

// storedVideoRotation returns 0 when the video is unknown or cannot be loaded;
// playback must not fail because of a display preference.
func storedVideoRotation(ctx context.Context, videoID int64) int {
	if videoID <= 0 {
		return 0
	}
	video, err := dbpkg.Default().GetVideo(ctx, videoID)
	if err != nil {
		logging.Error("load video rotation: %v", err)
		return 0
	}
	if video == nil {
		return 0
	}
	return video.Rotation
}

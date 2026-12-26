package client

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"time"

	"javboss/internal/common/logging"
	"javboss/internal/mpv"
)

// remoteVideoRotation returns 0 when the server cannot provide the angle;
// playback must not fail because of a display preference.
func (c *Client) remoteVideoRotation(ctx context.Context, videoID int64, cookie string) int {
	if videoID <= 0 {
		return 0
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	headers := make(http.Header)
	headers.Set("Cookie", cookie)
	response, err := c.remoteRequest(ctx, http.MethodGet, "/videos/"+strconv.FormatInt(videoID, 10), "", nil, headers)
	if err != nil {
		logging.Error("load remote video rotation: %v", err)
		return 0
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
		return 0
	}
	var video struct {
		Rotation int `json:"rotation"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 4<<20)).Decode(&video); err != nil {
		logging.Error("decode remote video rotation: %v", err)
		return 0
	}
	return video.Rotation
}

func (c *Client) videoRotationSaver(videoID int64, cookie string) mpv.RotationSaver {
	if videoID <= 0 {
		return nil
	}
	remote := c.remoteState()
	return func(ctx context.Context, degrees int) error {
		if remote == nil {
			return fmt.Errorf("rotation server unavailable")
		}
		if degrees != 0 && degrees != 90 && degrees != 180 && degrees != 270 {
			return fmt.Errorf("invalid video rotation")
		}
		target := *remote.base
		target.Path = "/videos/" + strconv.FormatInt(videoID, 10) + "/rotation"
		body, _ := json.Marshal(map[string]int{"rotation": degrees})
		req, err := http.NewRequestWithContext(ctx, http.MethodPatch, target.String(), bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Cookie", cookie)
		req.Header.Set("Content-Type", "application/json")
		res, err := c.transport.RoundTrip(req)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
		if res.StatusCode != http.StatusOK {
			return fmt.Errorf("save video rotation: HTTP %d", res.StatusCode)
		}
		return nil
	}
}

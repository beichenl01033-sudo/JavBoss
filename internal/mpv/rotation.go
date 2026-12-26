package mpv

import (
	"context"
	"fmt"
	"strconv"
	"time"

	"javboss/internal/common/logging"
)

const rotateMessage = "javboss-rotate"

// RotationSaver persists the clockwise rotation for the video bound to a playlist entry.
type RotationSaver func(ctx context.Context, degrees int) error

type playlistRotation struct {
	videoID int64
	initial int
	save    RotationSaver
}

func normalizedRotation(degrees int) int {
	if degrees == 90 || degrees == 180 || degrees == 270 {
		return degrees
	}
	return 0
}

func (e *playlistEvents) setRotations(entries map[int64]playlistRotation) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.rotationEntries = entries
}

// Called under the event lock when a file starts. Loadfile options carry the
// rotation known when the playlist was built; rotations changed later in this
// session must be reapplied when an entry of the same video is revisited.
func (e *playlistEvents) rotationLoadCallback() func() {
	entry := e.rotationEntries[e.entryID]
	e.rotation = entry.initial
	if entry.videoID <= 0 {
		return nil
	}
	current, ok := e.videoRotations[entry.videoID]
	if !ok || current == entry.initial {
		return nil
	}
	e.rotation = current
	endpoint := e.endpoint
	return func() {
		if err := runIPCCommand(endpoint, []any{"set_property", "video-rotate", current}); err != nil {
			logging.Error("restore mpv rotation: %v", err)
		}
	}
}

// Called under the event lock. Writes are chained in input order so quick
// repeated presses cannot store an older angle after a newer one.
func (e *playlistEvents) rotateCallback() func() {
	if !e.loaded {
		return nil
	}
	next := (e.rotation + 90) % 360
	e.rotation = next
	entry := e.rotationEntries[e.entryID]
	if entry.videoID > 0 {
		if e.videoRotations == nil {
			e.videoRotations = make(map[int64]int)
		}
		e.videoRotations[entry.videoID] = next
	}
	previous, done := e.rotationSaveDone, make(chan struct{})
	e.rotationSaveDone = done
	endpoint, save := e.endpoint, entry.save
	return func() {
		defer close(done)
		if previous != nil {
			<-previous
		}
		if err := runIPCCommand(endpoint, []any{"set_property", "video-rotate", next}); err != nil {
			logging.Error("rotate mpv video: %v", err)
			return
		}
		message := fmt.Sprintf("画面旋转：%d°", next)
		if save != nil {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if err := save(ctx, next); err != nil {
				logging.Error("save video rotation: %v", err)
				message += "（保存失败）"
			}
		}
		if err := runIPCCommand(endpoint, []any{"show-text", message, 1500}); err != nil {
			logging.Error("show mpv rotation: %v", err)
		}
	}
}

func rotationLoadOption(degrees int) string {
	return strconv.Itoa(normalizedRotation(degrees))
}

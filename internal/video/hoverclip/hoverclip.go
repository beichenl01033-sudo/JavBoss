// Package hoverclip builds short silent preview clips that play while the pointer
// rests on a cover: one-second excerpts spread across the video, joined into one
// small H.264 MP4 and cached on disk.
package hoverclip

import (
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"javboss/internal/common/logging"
	"javboss/internal/util"
)

const (
	segmentCount   = 10
	segmentSeconds = 1.0
	clipHeight     = 360
	maxWorkers     = 2
	buildTimeout   = 90 * time.Second
	// Bump when the clip layout or encoding changes so old cache files are ignored.
	cacheVersion = 1
)

var ErrUnavailable = errors.New("hover clip generation is unavailable or busy")
var ErrInvalidDuration = errors.New("video duration is unknown")

type buildFunc func(ctx context.Context, source string, starts []float64, length float64, output string) error

type job struct {
	done chan struct{}
	err  error
}

type cache struct {
	ctx     context.Context
	dir     string
	build   buildFunc
	mu      sync.Mutex
	jobs    map[int64]*job
	workers int
	ready   bool
}

var active atomic.Pointer[cache]

func Start(ctx context.Context, dir string) {
	active.Store(newCache(ctx, dir, buildWithFFmpeg))
}

func newCache(ctx context.Context, dir string, build buildFunc) *cache {
	return &cache{ctx: ctx, dir: dir, build: build, jobs: make(map[int64]*job)}
}

// Plan returns the excerpt start times and length for a video of the given duration.
// Short videos get a single excerpt from the start instead of overlapping pieces.
func Plan(duration float64) ([]float64, float64, error) {
	if math.IsNaN(duration) || math.IsInf(duration, 0) || duration <= 0 {
		return nil, 0, ErrInvalidDuration
	}
	if duration < 2*segmentCount*segmentSeconds {
		return []float64{0}, math.Min(duration, segmentCount*segmentSeconds), nil
	}
	starts := make([]float64, segmentCount)
	for i := range starts {
		starts[i] = math.Min(math.Floor(duration*(float64(i)+0.5)/segmentCount), math.Floor(duration-segmentSeconds))
	}
	return starts, segmentSeconds, nil
}

// Get returns the path of the cached clip, building it first when needed. A build
// keeps running when the caller goes away so the next hover finds it ready.
func Get(ctx context.Context, videoID int64, source string, duration float64) (string, error) {
	return active.Load().get(ctx, videoID, source, duration)
}

func (c *cache) get(ctx context.Context, videoID int64, source string, duration float64) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if c == nil || c.dir == "" || c.ctx.Err() != nil {
		return "", ErrUnavailable
	}
	starts, length, err := Plan(duration)
	if err != nil {
		return "", err
	}
	original, err := os.Stat(source)
	if err != nil {
		return "", fmt.Errorf("stat hover clip source: %w", err)
	}
	path := c.clipPath(videoID)
	c.mu.Lock()
	if err := c.initLocked(); err != nil {
		c.mu.Unlock()
		return "", err
	}
	if info, err := os.Stat(path); err == nil && info.Size() > 0 {
		c.mu.Unlock()
		return path, nil
	}
	j := c.jobs[videoID]
	if j == nil {
		if c.workers >= maxWorkers {
			c.mu.Unlock()
			return "", ErrUnavailable
		}
		j = &job{done: make(chan struct{})}
		c.jobs[videoID] = j
		c.workers++
		go c.generate(videoID, source, starts, length, original, j)
	}
	c.mu.Unlock()
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	case <-j.done:
		if j.err != nil {
			return "", j.err
		}
		return path, nil
	}
}

func (c *cache) clipPath(videoID int64) string {
	return filepath.Join(c.dir, fmt.Sprintf("%d_v%d.mp4", videoID, cacheVersion))
}

func (c *cache) generate(videoID int64, source string, starts []float64, length float64, original os.FileInfo, j *job) {
	ctx, cancel := context.WithTimeout(c.ctx, buildTimeout)
	defer cancel()
	err := c.buildAndSave(ctx, videoID, source, starts, length, original)
	if err != nil && !errors.Is(err, context.Canceled) && !errors.Is(err, ErrUnavailable) {
		logging.Error("build hover clip (video_id=%d): %v", videoID, err)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	j.err = err
	delete(c.jobs, videoID)
	c.workers--
	close(j.done)
}

func (c *cache) buildAndSave(ctx context.Context, videoID int64, source string, starts []float64, length float64, original os.FileInfo) error {
	tempDir, err := os.MkdirTemp(c.dir, ".clip-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tempDir)
	output := filepath.Join(tempDir, "clip.mp4")
	if err := c.build(ctx, source, starts, length, output); err != nil {
		return err
	}
	info, err := os.Stat(output)
	if err != nil {
		return err
	}
	if info.Size() == 0 {
		return errors.New("empty hover clip")
	}
	current, err := os.Stat(source)
	if err != nil {
		return err
	}
	if !os.SameFile(original, current) || current.Size() != original.Size() || !current.ModTime().Equal(original.ModTime()) {
		return errors.New("hover clip source changed during build")
	}
	return os.Rename(output, c.clipPath(videoID))
}

func (c *cache) initLocked() error {
	if c.ready {
		return nil
	}
	if err := os.MkdirAll(c.dir, 0755); err != nil {
		return fmt.Errorf("create hover clip cache: %w", err)
	}
	files, err := os.ReadDir(c.dir)
	if err != nil {
		return fmt.Errorf("read hover clip cache: %w", err)
	}
	for _, file := range files {
		if strings.HasPrefix(file.Name(), ".clip-") {
			_ = os.RemoveAll(filepath.Join(c.dir, file.Name()))
		}
	}
	c.ready = true
	return nil
}

// buildArgs seeks each excerpt on its own input, which is fast on long files, and
// joins them; 10-bit and HDR sources are converted to plain 8-bit 4:2:0 for browsers.
func buildArgs(source string, starts []float64, length float64, output string) []string {
	args := []string{"-nostdin", "-hide_banner", "-loglevel", "error", "-y"}
	filters := make([]string, 0, len(starts)+1)
	labels := ""
	for i, start := range starts {
		args = append(args, "-ss", formatSeconds(start), "-t", formatSeconds(length), "-an", "-sn", "-dn", "-i", source)
		filters = append(filters, fmt.Sprintf("[%d:v:0]scale=-2:%d,fps=24,setsar=1,format=yuv420p[v%d]", i, clipHeight, i))
		labels += fmt.Sprintf("[v%d]", i)
	}
	filters = append(filters, fmt.Sprintf("%sconcat=n=%d:v=1:a=0[out]", labels, len(starts)))
	return append(args,
		"-filter_complex", strings.Join(filters, ";"),
		"-map", "[out]",
		"-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
		"-pix_fmt", "yuv420p", "-movflags", "+faststart",
		output,
	)
}

func formatSeconds(value float64) string {
	return strconv.FormatFloat(value, 'f', 3, 64)
}

func buildWithFFmpeg(ctx context.Context, source string, starts []float64, length float64, output string) error {
	ffmpeg, err := util.ResolveFFmpegPath()
	if err != nil {
		return fmt.Errorf("%w: resolve ffmpeg: %v", ErrUnavailable, err)
	}
	out, err := util.BackgroundCommandContext(ctx, ffmpeg, buildArgs(source, starts, length, output)...).CombinedOutput()
	if err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return ctxErr
		}
		return fmt.Errorf("ffmpeg hover clip: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

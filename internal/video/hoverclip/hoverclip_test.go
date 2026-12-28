package hoverclip

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestPlan(t *testing.T) {
	tests := []struct {
		name     string
		duration float64
		starts   []float64
		length   float64
		err      error
	}{
		{name: "unknown", duration: 0, err: ErrInvalidDuration},
		{name: "negative", duration: -3, err: ErrInvalidDuration},
		{name: "short video plays from the start", duration: 6.5, starts: []float64{0}, length: 6.5},
		{name: "under twenty seconds is one excerpt", duration: 19, starts: []float64{0}, length: 10},
		{name: "spread across the video", duration: 1000, starts: []float64{50, 150, 250, 350, 450, 550, 650, 750, 850, 950}, length: 1},
		{name: "last excerpt stays inside", duration: 20.5, starts: []float64{1, 3, 5, 7, 9, 11, 13, 15, 17, 19}, length: 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			starts, length, err := Plan(tt.duration)
			if !errors.Is(err, tt.err) {
				t.Fatalf("err = %v, want %v", err, tt.err)
			}
			if !reflect.DeepEqual(starts, tt.starts) || length != tt.length {
				t.Fatalf("Plan(%v) = %v, %v; want %v, %v", tt.duration, starts, length, tt.starts, tt.length)
			}
		})
	}
}

func TestBuildArgsSeeksEachExcerpt(t *testing.T) {
	args := strings.Join(buildArgs("in.mkv", []float64{5, 15.5}, 1, "out.mp4"), " ")
	for _, want := range []string{
		"-ss 5.000 -t 1.000 -an -sn -dn -i in.mkv -ss 15.500 -t 1.000",
		"[0:v:0]scale=-2:360,fps=24,setsar=1,format=yuv420p[v0];[1:v:0]",
		"[v0][v1]concat=n=2:v=1:a=0[out]",
		"-c:v libx264", "-movflags +faststart out.mp4",
	} {
		if !strings.Contains(args, want) {
			t.Fatalf("args missing %q:\n%s", want, args)
		}
	}
}

func writeSource(t *testing.T, dir, name string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte("media"), 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestCacheBuildsOnceAndKeepsBuildingAfterTheCallerLeaves(t *testing.T) {
	dir := t.TempDir()
	source := writeSource(t, dir, "a.mp4")
	release := make(chan struct{})
	var builds atomic.Int32
	c := newCache(t.Context(), filepath.Join(dir, "clips"), func(ctx context.Context, _ string, starts []float64, length float64, output string) error {
		builds.Add(1)
		if len(starts) != segmentCount || length != segmentSeconds {
			t.Errorf("plan: %v %v", starts, length)
		}
		select {
		case <-release:
		case <-ctx.Done():
			return ctx.Err()
		}
		return os.WriteFile(output, []byte("clip"), 0600)
	})

	// The first caller gives up; the build carries on for the next hover.
	leaving, cancel := context.WithCancel(t.Context())
	errs := make(chan error, 1)
	go func() {
		_, err := c.get(leaving, 1, source, 600)
		errs <- err
	}()
	waitFor(t, func() bool { return builds.Load() == 1 })
	cancel()
	if err := <-errs; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled caller: %v", err)
	}

	var wg sync.WaitGroup
	paths := make([]string, 2)
	for i := range paths {
		wg.Add(1)
		go func() {
			defer wg.Done()
			path, err := c.get(t.Context(), 1, source, 600)
			if err != nil {
				t.Error(err)
			}
			paths[i] = path
		}()
	}
	time.Sleep(50 * time.Millisecond)
	close(release)
	wg.Wait()
	if builds.Load() != 1 {
		t.Fatalf("builds = %d, want 1", builds.Load())
	}
	if paths[0] == "" || paths[0] != paths[1] || filepath.Base(paths[0]) != "1_v1.mp4" {
		t.Fatalf("paths: %v", paths)
	}
	if data, err := os.ReadFile(paths[0]); err != nil || string(data) != "clip" {
		t.Fatalf("cached clip: %q %v", data, err)
	}
	if _, err := c.get(t.Context(), 1, source, 600); err != nil || builds.Load() != 1 {
		t.Fatalf("cached read rebuilt: %v builds=%d", err, builds.Load())
	}
	leftovers, _ := filepath.Glob(filepath.Join(dir, "clips", ".clip-*"))
	if len(leftovers) != 0 {
		t.Fatalf("temporary build dirs left: %v", leftovers)
	}
}

func TestCacheLimitsConcurrentBuilds(t *testing.T) {
	dir := t.TempDir()
	release := make(chan struct{})
	started := make(chan struct{}, maxWorkers)
	c := newCache(t.Context(), filepath.Join(dir, "clips"), func(ctx context.Context, _ string, _ []float64, _ float64, output string) error {
		started <- struct{}{}
		<-release
		return os.WriteFile(output, []byte("clip"), 0600)
	})
	var wg sync.WaitGroup
	for id := int64(1); id <= maxWorkers; id++ {
		source := writeSource(t, dir, strconv.FormatInt(id, 10)+".mp4")
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := c.get(t.Context(), id, source, 600); err != nil {
				t.Error(err)
			}
		}()
		<-started
	}
	if _, err := c.get(t.Context(), 99, writeSource(t, dir, "busy.mp4"), 600); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("busy cache: %v", err)
	}
	close(release)
	wg.Wait()
}

func TestCacheRejectsChangedSourcesAndUnknownDurations(t *testing.T) {
	dir := t.TempDir()
	source := writeSource(t, dir, "a.mp4")
	c := newCache(t.Context(), filepath.Join(dir, "clips"), func(_ context.Context, _ string, _ []float64, _ float64, output string) error {
		if err := os.WriteFile(source, []byte("replaced media"), 0600); err != nil {
			return err
		}
		return os.WriteFile(output, []byte("clip"), 0600)
	})
	if _, err := c.get(t.Context(), 1, source, 600); err == nil || !strings.Contains(err.Error(), "changed") {
		t.Fatalf("changed source: %v", err)
	}
	if _, err := os.Stat(c.clipPath(1)); !os.IsNotExist(err) {
		t.Fatalf("clip of a changed source was cached: %v", err)
	}
	if _, err := c.get(t.Context(), 1, source, 0); !errors.Is(err, ErrInvalidDuration) {
		t.Fatalf("unknown duration: %v", err)
	}
	if _, err := newCache(t.Context(), "", nil).get(t.Context(), 1, source, 600); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("disabled cache: %v", err)
	}
}

func TestBuildWithRealFFmpeg(t *testing.T) {
	ffmpeg := os.Getenv("JAVBOSS_TEST_FFMPEG")
	if ffmpeg == "" {
		var err error
		if ffmpeg, err = exec.LookPath("ffmpeg"); err != nil {
			t.Skip("set JAVBOSS_TEST_FFMPEG or put ffmpeg on PATH")
		}
	}
	dir := t.TempDir()
	source := filepath.Join(dir, "source.mkv")
	// A 10-bit HEVC-like pixel format exercises the 8-bit conversion browsers need.
	out, err := exec.CommandContext(t.Context(), ffmpeg, "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=60", "-pix_fmt", "yuv420p10le", "-c:v", "libx264", "-preset", "ultrafast", "-g", "300", source).CombinedOutput()
	if err != nil {
		t.Fatalf("create fixture: %v: %s", err, out)
	}
	starts, length, err := Plan(60)
	if err != nil {
		t.Fatal(err)
	}
	output := filepath.Join(dir, "clip.mp4")
	if out, err := exec.CommandContext(t.Context(), ffmpeg, buildArgs(source, starts, length, output)...).CombinedOutput(); err != nil {
		t.Fatalf("build clip: %v: %s", err, out)
	}
	probe, _ := exec.CommandContext(t.Context(), ffmpeg, "-hide_banner", "-i", output).CombinedOutput()
	info := string(probe)
	match := regexp.MustCompile(`Duration: 00:00:(\d+\.\d+)`).FindStringSubmatch(info)
	if match == nil {
		t.Fatalf("no duration in probe:\n%s", info)
	}
	if seconds, _ := strconv.ParseFloat(match[1], 64); seconds < 9.5 || seconds > 10.5 {
		t.Fatalf("clip duration %v, want about 10s", seconds)
	}
	for _, want := range []string{"Video: h264", "yuv420p(", "x360"} {
		if !strings.Contains(info, want) {
			t.Fatalf("probe missing %q:\n%s", want, info)
		}
	}
	if strings.Contains(info, "Audio:") {
		t.Fatalf("clip has audio:\n%s", info)
	}
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatal("condition not met")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

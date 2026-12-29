package mpv

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func prefetchQueues(lengths ...int) [][]PlaylistItem {
	queues := make([][]PlaylistItem, len(lengths))
	for tile, n := range lengths {
		for i := range n {
			queues[tile] = append(queues[tile], PlaylistItem{
				Path:    fmt.Sprintf("Z:/t%d.mp4", tile),
				Options: PlayOptions{StartTimeSec: float64(i)},
			})
		}
	}
	return queues
}

func keyNames(keys []gridPrefetchKey) []string {
	names := make([]string, len(keys))
	for i, key := range keys {
		names[i] = fmt.Sprintf("%s@%g", strings.TrimSuffix(strings.TrimPrefix(key.path, "Z:/"), ".mp4"), key.start)
	}
	return names
}

func allPaths(string) bool { return true }

func TestGridPrefetchOrderReadsFollowingRoundsFirst(t *testing.T) {
	queues := prefetchQueues(9, 9, 3, 8)
	done := map[gridPrefetchKey]bool{{path: "Z:/t1.mp4", start: 3}: true}
	got := keyNames(gridPrefetchOrder(queues, []int{2, 2, 2, -1}, done, allPaths))
	want := []string{
		// +1 (t1@3 already read, t2 has no third entry after its last; t3 closed)
		"t0@3",
		"t0@4", "t1@4",
		"t0@5", "t1@5",
		"t0@6", "t1@6",
		"t0@7", "t1@7",
		// then the earlier rounds
		"t0@1", "t1@1", "t2@1",
		"t0@0", "t1@0", "t2@0",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("order\n got %v\nwant %v", got, want)
	}

	onlyT0 := func(path string) bool { return strings.HasSuffix(path, "t0.mp4") }
	if got := keyNames(gridPrefetchOrder(queues, []int{0, 0, 0, 0}, nil, onlyT0)); !reflect.DeepEqual(got, []string{"t0@1", "t0@2", "t0@3", "t0@4", "t0@5"}) {
		t.Fatalf("local paths must be skipped: %v", got)
	}

	// The same highlight dealt to two tiles is read once.
	same := [][]PlaylistItem{
		{{Path: "Z:/a.mp4"}, {Path: "Z:/a.mp4", Options: PlayOptions{StartTimeSec: 9}}},
		{{Path: "Z:/b.mp4"}, {Path: "Z:/a.mp4", Options: PlayOptions{StartTimeSec: 9}}},
	}
	if got := gridPrefetchOrder(same, []int{0, 0}, nil, allPaths); len(got) != 1 {
		t.Fatalf("duplicate entry read twice: %v", got)
	}
}

type warmRecorder struct {
	mu      sync.Mutex
	warmed  []string
	running int
	peak    int
	release chan struct{} // nil: return at once
	err     error
}

func (w *warmRecorder) warm(ctx context.Context, key gridPrefetchKey) error {
	w.mu.Lock()
	w.warmed = append(w.warmed, keyNames([]gridPrefetchKey{key})[0])
	w.running++
	w.peak = max(w.peak, w.running)
	release := w.release
	w.mu.Unlock()
	if release != nil {
		select {
		case <-release:
		case <-ctx.Done():
		}
	}
	w.mu.Lock()
	w.running--
	w.mu.Unlock()
	return w.err
}

func (w *warmRecorder) snapshot() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return slices.Clone(w.warmed)
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if ok() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestGridPrefetcherWarmsEachEntryOnceAroundTheTiles(t *testing.T) {
	rec := &warmRecorder{}
	p := newGridPrefetcher(prefetchQueues(8, 8), rec.warm, allPaths)
	defer p.stop()

	p.moved(0, 0)
	p.moved(1, 0)
	waitFor(t, "five rounds ahead", func() bool { return len(rec.snapshot()) == 10 })
	got := rec.snapshot()
	slices.Sort(got)
	want := []string{"t0@1", "t0@2", "t0@3", "t0@4", "t0@5", "t1@1", "t1@2", "t1@3", "t1@4", "t1@5"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("warmed %v, want %v", got, want)
	}

	// → then ←: only the newly reachable round is read; nothing twice.
	p.moved(0, 1)
	p.moved(1, 1)
	waitFor(t, "the sixth round", func() bool { return len(rec.snapshot()) == 12 })
	p.moved(0, 0)
	p.moved(1, 0)
	time.Sleep(50 * time.Millisecond)
	got = rec.snapshot()
	if extra := got[10:]; !reflect.DeepEqual(extra, []string{"t0@6", "t1@6"}) && !reflect.DeepEqual(extra, []string{"t1@6", "t0@6"}) {
		t.Fatalf("after moving: %v", got)
	}
	if len(got) != 12 {
		t.Fatalf("entries warmed again: %v", got)
	}
}

func TestGridPrefetcherRunsTwoAtATimeAndStopsWithTheGrid(t *testing.T) {
	rec := &warmRecorder{release: make(chan struct{})}
	p := newGridPrefetcher(prefetchQueues(8, 8, 8, 8), rec.warm, allPaths)
	for tile := range 4 {
		p.moved(tile, 0)
	}
	waitFor(t, "two reads in flight", func() bool {
		rec.mu.Lock()
		defer rec.mu.Unlock()
		return rec.running == 2
	})
	time.Sleep(50 * time.Millisecond)
	// The first reads are the next round of the first tiles.
	if got := rec.snapshot(); len(got) != 2 || !slices.Contains(got, "t0@1") || !slices.Contains(got, "t1@1") {
		t.Fatalf("first reads %v", got)
	}

	p.stop()
	waitFor(t, "in-flight reads to be cancelled", func() bool {
		rec.mu.Lock()
		defer rec.mu.Unlock()
		return rec.running == 0
	})
	close(rec.release)
	time.Sleep(50 * time.Millisecond)
	if got := rec.snapshot(); len(got) != 2 || rec.peak != 2 {
		t.Fatalf("reads after stop: %v peak=%d", got, rec.peak)
	}
}

func TestGridPrefetcherSkipsClosedTilesAndMissingFFmpeg(t *testing.T) {
	rec := &warmRecorder{}
	p := newGridPrefetcher(prefetchQueues(4, 4), rec.warm, allPaths)
	defer p.stop()
	p.closed(1)
	p.moved(1, 0)
	p.moved(0, 0)
	waitFor(t, "tile 1 reads", func() bool { return len(rec.snapshot()) == 3 })
	time.Sleep(50 * time.Millisecond)
	for _, name := range rec.snapshot() {
		if strings.HasPrefix(name, "t1") {
			t.Fatalf("closed tile read: %v", rec.snapshot())
		}
	}

	missing := &warmRecorder{err: gridPrefetchUnavailableError{errors.New("not installed")}}
	q := newGridPrefetcher(prefetchQueues(8), missing.warm, allPaths)
	defer q.stop()
	q.moved(0, 0)
	time.Sleep(100 * time.Millisecond)
	// Both workers may have started before the first failure was seen.
	if got := missing.snapshot(); len(got) == 0 || len(got) > gridPrefetchWorkers {
		t.Fatalf("missing FFmpeg kept reading: %v", got)
	}
}

func TestGridPrefetchArgsCopyFromTheStartWithoutDecoding(t *testing.T) {
	got := strings.Join(gridPrefetchArgs(gridPrefetchKey{path: `Z:\a b.mp4`, start: 12.5}), " ")
	for _, want := range []string{"-ss 12.500 -i Z:\\a b.mp4", "-t 5", "-c copy", "-f null -", "-map 0:v? -map 0:a?"} {
		if !strings.Contains(got, want) {
			t.Fatalf("args %q lack %q", got, want)
		}
	}
	if strings.Index(got, "-ss") > strings.Index(got, "-i") {
		t.Fatal("-ss must precede -i to seek by index instead of reading from the start")
	}
}

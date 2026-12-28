package mpv

import (
	"encoding/json"
	"testing"
	"time"
)

func TestWatchEventsCountUnpausedTimeAfterPlaybackStarts(t *testing.T) {
	e := &playlistEvents{}
	start := time.Now()
	property := func(name string, value bool) playlistEvent {
		data, _ := json.Marshal(value)
		return playlistEvent{Event: "property-change", Name: name, Data: data}
	}
	for _, step := range []struct {
		at    int
		event playlistEvent
		want  int
	}{
		{0, playlistEvent{Event: "start-file", EntryID: 1}, 0},
		{1, property("pause", false), 0},
		{2, property("paused-for-cache", true), 0},
		{5, playlistEvent{Event: "file-loaded"}, 0},
		{5, property("core-idle", false), 0},
		{5, playlistEvent{Event: "playback-restart"}, 0},
		{15, property("pause", true), 10},
		{20, playlistEvent{Event: "seek"}, 10},
		{25, property("pause", false), 10},
		{30, property("paused-for-cache", true), 15},
		{35, playlistEvent{Event: "seek"}, 20},
		{40, property("paused-for-cache", false), 25},
		{45, playlistEvent{Event: "seek"}, 30},
		{46, property("core-idle", true), 31},
		{47, property("seeking", true), 32},
		{48, playlistEvent{Event: "seek"}, 33},
		{49, playlistEvent{Event: "seek"}, 34},
		{50, property("seeking", false), 35},
		{51, playlistEvent{Event: "playback-restart"}, 36},
		{56, property("eof-reached", true), 41},
		{60, playlistEvent{Event: "seek"}, 41},
		{65, property("eof-reached", false), 41},
		{66, playlistEvent{Event: "end-file"}, 42},
		{70, playlistEvent{Event: "start-file", EntryID: 2}, 0},
		{71, playlistEvent{Event: "seek"}, 0},
		{72, playlistEvent{Event: "end-file"}, 0},
	} {
		e.handleAt(step.event, start.Add(time.Duration(step.at)*time.Second))
		if got := int(e.watch.total / time.Second); got != step.want {
			t.Fatalf("at %d %s: got %d want %d", step.at, step.event.Event, got, step.want)
		}
	}
}

func TestHighlightViewsNeedFiveUnpausedSeconds(t *testing.T) {
	views := map[int64]int{}
	e := &playlistEvents{viewCallbacks: map[int64]func(){
		1: func() { views[1]++ },
		2: func() { views[2]++ },
	}}
	start := time.Now()
	at := func(second int) time.Time { return start.Add(time.Duration(second) * time.Second) }
	pause := func(value bool) playlistEvent {
		data, _ := json.Marshal(value)
		return playlistEvent{Event: "property-change", Name: "pause", Data: data}
	}
	run := func(callback func()) {
		if callback != nil {
			callback()
		}
	}
	tick := func(second int) {
		e.watch.advance(at(second))
		run(e.viewCallbackLocked())
	}
	playing := func(entry int64, second int) {
		for _, event := range []playlistEvent{{Event: "start-file", EntryID: entry}, {Event: "file-loaded"}, {Event: "playback-restart"}} {
			run(e.handleAt(event, at(second)))
		}
	}

	// Four seconds of playback around a pause, then skipped: not a view.
	playing(1, 0)
	tick(2)
	run(e.handleAt(pause(true), at(3)))
	tick(9)
	run(e.handleAt(pause(false), at(10)))
	run(e.handleAt(playlistEvent{Event: "end-file"}, at(11)))
	if views[1] != 0 {
		t.Fatalf("a four-second entry counted as a view")
	}

	// Five seconds counts once, from the tick, and end-file does not repeat it.
	playing(2, 20)
	tick(24)
	tick(26)
	tick(27)
	run(e.handleAt(playlistEvent{Event: "end-file"}, at(30)))
	if views[2] != 1 {
		t.Fatalf("views = %d, want 1", views[2])
	}

	// A view reached between ticks is caught at end-file; a replay counts again.
	playing(2, 40)
	run(e.handleAt(playlistEvent{Event: "end-file"}, at(45)))
	if views[2] != 2 {
		t.Fatalf("end-file missed a view: %d", views[2])
	}

	// Entries without a view callback never count.
	playing(3, 50)
	tick(60)
	if len(views) != 1 || views[2] != 2 {
		t.Fatalf("unexpected view: %v", views)
	}
}

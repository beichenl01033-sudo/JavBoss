package mpv

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func TestRotationFollowsVideoAcrossEntriesAndKeepsSaveOrder(t *testing.T) {
	commands := make(chan []any, 32)
	previous := dialMPVIPCOverride
	t.Cleanup(func() { dialMPVIPCOverride = previous })
	dialMPVIPCOverride = func(string, time.Duration) (io.ReadWriteCloser, error) {
		client, server := net.Pipe()
		go func() {
			defer server.Close()
			var request struct {
				Command   []any `json:"command"`
				RequestID int64 `json:"request_id"`
			}
			if json.NewDecoder(server).Decode(&request) != nil {
				return
			}
			commands <- request.Command
			_ = json.NewEncoder(server).Encode(map[string]any{"request_id": request.RequestID, "error": "success"})
		}()
		return client, nil
	}
	saves := make(chan int, 8)
	save := func(_ context.Context, degrees int) error { saves <- degrees; return nil }
	e := &playlistEvents{}
	e.setRotations(map[int64]playlistRotation{
		7: {videoID: 1, initial: 90, save: save},
		8: {videoID: 1, initial: 90, save: save},
		9: {videoID: 2, initial: 0},
	})
	rotate := func() func() {
		return e.handle(playlistEvent{Event: "client-message", Args: []string{rotateMessage}})
	}

	e.handle(playlistEvent{Event: "start-file", EntryID: 7})
	if rotate() != nil {
		t.Fatal("rotation accepted before the file loaded")
	}
	if e.handle(playlistEvent{Event: "file-loaded"}) != nil {
		t.Fatal("unchanged stored rotation was reapplied")
	}
	if e.handle(playlistEvent{Event: "client-message", Args: []string{rotateMessage, "extra"}}) != nil {
		t.Fatal("malformed rotate message accepted")
	}
	first, second := rotate(), rotate()
	if first == nil || second == nil {
		t.Fatal("rotate callback missing")
	}
	// Event goroutines can start out of order; the later press must wait.
	done := make(chan struct{})
	go func() { second(); close(done) }()
	first()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("queued rotation blocked")
	}
	if got := []int{<-saves, <-saves}; got[0] != 180 || got[1] != 270 {
		t.Fatalf("saved rotations = %v, want [180 270]", got)
	}

	// Another entry of the same video was queued with the old angle.
	e.handle(playlistEvent{Event: "end-file"})
	e.handle(playlistEvent{Event: "start-file", EntryID: 8})
	restore := e.handle(playlistEvent{Event: "file-loaded"})
	if restore == nil {
		t.Fatal("session rotation was not reapplied to the same video")
	}
	drain(commands)
	restore()
	if got := <-commands; got[0] != "set_property" || got[1] != "video-rotate" || got[2] != float64(270) {
		t.Fatalf("restore command = %v", got)
	}
	next := rotate()
	next()
	if got := <-saves; got != 0 {
		t.Fatalf("rotation after 270 = %d, want 0", got)
	}

	// A different video keeps its own angle and may have no saver.
	e.handle(playlistEvent{Event: "start-file", EntryID: 9})
	if e.handle(playlistEvent{Event: "file-loaded"}) != nil {
		t.Fatal("another video's rotation leaked")
	}
	drain(commands)
	rotate()()
	var sent []string
	for len(commands) > 0 {
		command, _ := json.Marshal(<-commands)
		sent = append(sent, string(command))
	}
	if strings.Join(sent, " ") != `["set_property","video-rotate",90] ["show-text","画面旋转：90°",1500]` {
		t.Fatalf("commands = %v", sent)
	}
	select {
	case got := <-saves:
		t.Fatalf("video without saver stored %d", got)
	default:
	}
}

func TestRotationLoadOptionAndArgs(t *testing.T) {
	for input, want := range map[int]string{0: "0", 90: "90", 180: "180", 270: "270", 45: "0", -90: "0", 360: "0"} {
		if got := rotationLoadOption(input); got != want {
			t.Errorf("rotationLoadOption(%d) = %q, want %q", input, got, want)
		}
	}
	command, err := buildPlaylistLoadFileCommand(PlaylistItem{Path: "movie.mp4", Options: PlayOptions{Rotation: 270}}, "append")
	if err != nil {
		t.Fatal(err)
	}
	if options := command[4].(map[string]string); options["video-rotate"] != "270" {
		t.Fatalf("loadfile options = %v", options)
	}
}

func drain(commands chan []any) {
	for {
		select {
		case <-commands:
		case <-time.After(50 * time.Millisecond):
			return
		}
	}
}

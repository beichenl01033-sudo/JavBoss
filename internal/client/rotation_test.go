package client

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestClientVideoRotationLoadAndSave(t *testing.T) {
	status := http.StatusOK
	want := 90
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "session=test" {
			t.Error("missing cookie")
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/videos/12":
			_ = json.NewEncoder(w).Encode(map[string]any{"id": 12, "rotation": 180})
		case r.Method == http.MethodPatch && r.URL.Path == "/videos/12/rotation":
			var body struct {
				Rotation int `json:"rotation"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Rotation != want {
				t.Error("wrong rotation", body, err)
			}
			w.WriteHeader(status)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	c := newTestClient(t, server.URL, nil)
	if got := c.remoteVideoRotation(context.Background(), 12, "session=test"); got != 180 {
		t.Fatalf("rotation = %d, want 180", got)
	}
	save := c.videoRotationSaver(12, "session=test")
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("save sent to a different server after switching connections")
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer other.Close()
	if err := c.setRemoteURL(other.URL); err != nil {
		t.Fatal(err)
	}
	if err := save(context.Background(), 90); err != nil {
		t.Fatal(err)
	}
	status = http.StatusInternalServerError
	if err := save(context.Background(), 90); err == nil {
		t.Fatal("save failure ignored")
	}
	if err := save(context.Background(), 45); err == nil {
		t.Fatal("invalid rotation accepted")
	}
}

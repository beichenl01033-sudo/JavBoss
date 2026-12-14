package migrations

import (
	"database/sql"
	"encoding/json"
	"testing"

	_ "github.com/mattn/go-sqlite3"
)

func TestAddPlayerHotkeyDefaults(t *testing.T) {
	tests := []struct {
		name  string
		saved *string
		want  []map[string]any
	}{
		{name: "no saved list", saved: nil, want: nil},
		{name: "empty saved list", saved: ptr(""), want: nil},
		{
			name:  "custom list keeps user keys and gains new actions",
			saved: ptr(`[{"key":"a","action":"seek","amount":-1},{"key":"ArrowUp","action":"volume","amount":5},{"key":"M","action":"seek","amount":10},{"key":"F2","action":"toggle_playlist","amount":0}]`),
			want: []map[string]any{
				{"key": "a", "action": "seek", "amount": -1.0},
				{"key": "ArrowUp", "action": "volume", "amount": 5.0},
				{"key": "M", "action": "seek", "amount": 10.0},
				{"key": "F2", "action": "toggle_playlist", "amount": 0.0},
				{"key": "PageUp", "action": "playlist_prev", "amount": 0.0},
				{"key": "PageDown", "action": "playlist_next", "amount": 0.0},
				{"key": "Enter", "action": "fullscreen", "amount": 0.0},
				{"key": "h", "action": "add_highlight", "amount": 0.0},
				{"key": "j", "action": "toggle_highlights", "amount": 0.0},
				{"key": "WheelUp", "action": "volume", "amount": 5.0},
				{"key": "WheelDown", "action": "volume", "amount": -5.0},
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			db, err := sql.Open("sqlite3", ":memory:")
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			tx, err := db.Begin()
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback()
			if _, err := tx.Exec(`CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT, created_at DATETIME, updated_at DATETIME)`); err != nil {
				t.Fatal(err)
			}
			if tt.saved != nil {
				if _, err := tx.Exec(`INSERT INTO config (key, value) VALUES ('player_hotkeys', ?)`, *tt.saved); err != nil {
					t.Fatal(err)
				}
			}
			// Running twice must not duplicate entries.
			for range 2 {
				if err := addPlayerHotkeyDefaults(t.Context(), tx); err != nil {
					t.Fatal(err)
				}
			}
			var value sql.NullString
			err = tx.QueryRow(`SELECT value FROM config WHERE key = 'player_hotkeys'`).Scan(&value)
			if tt.saved == nil {
				if err != sql.ErrNoRows {
					t.Fatalf("migration created a hotkey row: %q, %v", value.String, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if tt.want == nil {
				if value.String != *tt.saved {
					t.Fatalf("value changed to %q", value.String)
				}
				return
			}
			var got []map[string]any
			if err := json.Unmarshal([]byte(value.String), &got); err != nil {
				t.Fatal(err)
			}
			gotJSON, _ := json.Marshal(got)
			wantJSON, _ := json.Marshal(tt.want)
			if string(gotJSON) != string(wantJSON) {
				t.Fatalf("hotkeys =\n%s\nwant\n%s", gotJSON, wantJSON)
			}
		})
	}
}

func ptr(value string) *string { return &value }

package migrations

import (
	"database/sql"
	"testing"

	_ "github.com/mattn/go-sqlite3"
)

func TestAddVideoRotation(t *testing.T) {
	tests := []struct {
		name  string
		saved *string
		want  *string
	}{
		{name: "no saved list", saved: nil, want: nil},
		{name: "empty saved list", saved: ptr(""), want: ptr("")},
		{
			name:  "custom list gains rotate",
			saved: ptr(`[{"key":"a","action":"seek","amount":-1}]`),
			want:  ptr(`[{"action":"seek","amount":-1,"key":"a"},{"action":"rotate","amount":0,"key":"r"}]`),
		},
		{
			name:  "key r already used",
			saved: ptr(`[{"key":"R","action":"seek","amount":10}]`),
			want:  ptr(`[{"key":"R","action":"seek","amount":10}]`),
		},
		{
			name:  "rotate already bound",
			saved: ptr(`[{"key":"F2","action":"rotate","amount":0}]`),
			want:  ptr(`[{"key":"F2","action":"rotate","amount":0}]`),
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
			if _, err := tx.Exec(`CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT, created_at DATETIME, updated_at DATETIME);
CREATE TABLE video (id integer PRIMARY KEY, manual_scraped_at integer NOT NULL DEFAULT 0);
INSERT INTO video (id) VALUES (1)`); err != nil {
				t.Fatal(err)
			}
			if tt.saved != nil {
				if _, err := tx.Exec(`INSERT INTO config (key, value) VALUES ('player_hotkeys', ?)`, *tt.saved); err != nil {
					t.Fatal(err)
				}
			}
			if err := addVideoRotation(t.Context(), tx); err != nil {
				t.Fatal(err)
			}
			var rotation int
			if err := tx.QueryRow(`SELECT rotation FROM video WHERE id = 1`).Scan(&rotation); err != nil || rotation != 0 {
				t.Fatalf("rotation = %d, %v; want 0", rotation, err)
			}
			var value string
			err = tx.QueryRow(`SELECT value FROM config WHERE key = 'player_hotkeys'`).Scan(&value)
			if tt.want == nil {
				if err != sql.ErrNoRows {
					t.Fatalf("migration created a hotkey row: %q, %v", value, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if value != *tt.want {
				t.Fatalf("hotkeys = %s, want %s", value, *tt.want)
			}
		})
	}
}

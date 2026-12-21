package migrations

import (
	"database/sql"
	"testing"

	_ "github.com/mattn/go-sqlite3"
)

func TestNormalizeVideoLocationModifiedAtUTC(t *testing.T) {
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
	if _, err := tx.Exec(`
		CREATE TABLE video_location (id INTEGER PRIMARY KEY, modified_at DATETIME);
		INSERT INTO video_location VALUES
			(1, '2026-12-21 05:58:27.3848574+08:00'),
			(2, '2026-12-20 21:11:16.146297+00:00'),
			(3, '2026-01-01 00:00:00-05:00'),
			(4, 'not a time'),
			(5, NULL);
	`); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := normalizeVideoLocationModifiedAtUTC(t.Context(), tx); err != nil {
			t.Fatal(err)
		}
	}
	want := map[int]sql.NullString{
		// Same instants, rewritten with the +00:00 offset that scans store.
		1: {String: "2026-12-20 21:58:27.3848574+00:00", Valid: true},
		2: {String: "2026-12-20 21:11:16.146297+00:00", Valid: true},
		3: {String: "2026-01-01 05:00:00+00:00", Valid: true},
		4: {String: "not a time", Valid: true},
		5: {},
	}
	for id, expected := range want {
		var got sql.NullString
		if err := tx.QueryRow("SELECT CAST(modified_at AS TEXT) FROM video_location WHERE id = ?", id).Scan(&got); err != nil {
			t.Fatalf("id %d: %v", id, err)
		}
		if got != expected {
			t.Fatalf("id %d: modified_at = %#v, want %#v", id, got, expected)
		}
	}
	// The renamed file now sorts by its real instant, after the later scan.
	var newest int
	if err := tx.QueryRow("SELECT id FROM video_location WHERE id IN (1, 2) ORDER BY modified_at DESC LIMIT 1").Scan(&newest); err != nil || newest != 1 {
		t.Fatalf("newest = %d, err = %v", newest, err)
	}
}

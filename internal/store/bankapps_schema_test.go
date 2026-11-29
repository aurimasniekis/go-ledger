package store

import (
	"context"
	"database/sql"
	"strings"
	"testing"
)

// TestBankApplicationsConstraints pins the CHECK constraints of
// bank_applications (migration 0035, ADR-0066 task S7): the database refuses
// what the service validates, so a bug cannot store it.
func TestBankApplicationsConstraints(t *testing.T) {
	ctx := context.Background()
	db := openTest(t, tempPath(t), Options{})
	const (
		id  = "01JD3Y4C8V9M2Q7W5R6T0XZ00A"
		at  = "2026-11-22T09:00:00.000000000Z"
		uid = "11111111-2222-3333-4444-555555555555"
		fp  = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	)
	// base is a valid row; each case replaces one column's value.
	base := map[string]string{"id": "'" + id + "'", "name": "'alpha'", "provider": "'enablebanking'", "mode": "'app'", "environment": "'production'",
		"app_id": "'" + uid + "'", "base_url": "NULL", "enabled": "1", "public_key_sha256": "'" + fp + "'", "version": "1",
		"created_at": "'" + at + "'", "updated_at": "'" + at + "'"}
	cols := []string{"id", "name", "provider", "mode", "environment", "app_id", "base_url", "enabled", "public_key_sha256", "version", "created_at", "updated_at"}
	insert := func(over map[string]string) error {
		vals := make([]string, len(cols))
		for i, c := range cols {
			vals[i] = base[c]
			if v, ok := over[c]; ok {
				vals[i] = v
			}
		}
		return db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "INSERT INTO bank_applications ("+strings.Join(cols, ", ")+") VALUES ("+strings.Join(vals, ", ")+")")
			return err
		})
	}
	bad := map[string]map[string]string{
		"short id":                  {"id": "'01JD3Y'"},
		"id with an excluded digit": {"id": "'01JD3Y4C8V9M2Q7W5R6T0XZ00U'"},
		"empty name":                {"name": "''"},
		"upper-case name":           {"name": "'Alpha'"},
		"name with a space":         {"name": "'my app'"},
		"name starting with dash":   {"name": "'-alpha'"},
		"name over 64":              {"name": "'" + strings.Repeat("a", 65) + "'"},
		"unknown provider":          {"provider": "'other'"},
		"unknown mode":              {"mode": "'sandbox'"},
		"unknown environment":       {"environment": "'staging'"},
		"short application id":      {"app_id": "'abc'"},
		"empty base url":            {"base_url": "''"},
		"base url over 2048":        {"base_url": "'" + strings.Repeat("a", 2049) + "'"},
		"enabled 2":                 {"enabled": "2"},
		"short fingerprint":         {"public_key_sha256": "'abcd'"},
		"upper-case fingerprint":    {"public_key_sha256": "'" + strings.ToUpper(fp) + "'"},
		"version 0":                 {"version": "0"},
		"badly spelled created_at":  {"created_at": "'2026-11-22 09:00:00'"},
		"badly spelled updated_at":  {"updated_at": "'2026-11-22T09:00:00Z'"},
		"null app id":               {"app_id": "NULL"},
	}
	for name, over := range bad {
		if err := insert(over); err == nil {
			t.Errorf("%s: the row was stored", name)
		}
	}
	if err := insert(map[string]string{"base_url": "'https://api.example.com'", "mode": "'developer'", "environment": "'sandbox'", "enabled": "0"}); err != nil {
		t.Fatalf("a valid row: %v", err)
	}
	// The name is unique.
	if err := insert(map[string]string{"id": "'01JD3Y4C8V9M2Q7W5R6T0XZ00B'"}); err == nil {
		t.Error("a second row with the same name was stored")
	}
}

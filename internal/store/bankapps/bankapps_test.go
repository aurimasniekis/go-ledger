package bankapps_test

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	dom "github.com/aurimasniekis/go-ledger/internal/domain/bankapps"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	bankappsstore "github.com/aurimasniekis/go-ledger/internal/store/bankapps"
)

var t0 = time.Date(2026, 11, 22, 9, 0, 0, 0, time.UTC)

const (
	idA    = "01JD3Y4C8V9M2Q7W5R6T0XZ00A"
	idB    = "01JD3Y4C8V9M2Q7W5R6T0XZ00B"
	appID1 = "11111111-2222-3333-4444-555555555555"
	appID2 = "66666666-7777-8888-9999-000000000000"
	// A stand-in for a sealed key: the store never opens it.
	sealed1 = "v1.sealed-1"
	sealed2 = "v1.sealed-2"
	fp      = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
)

func openDB(t *testing.T) *store.DB {
	t.Helper()
	db, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "ledger.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func newStore(t *testing.T) (*bankappsstore.Store, *store.DB) {
	db := openDB(t)
	return bankappsstore.New(db, store.NewAuditLog(db), func() time.Time { return t0 }), db
}

func app(id, name, mode, env string) dom.Application {
	return dom.Application{ID: id, Name: name, Provider: dom.ProviderEnableBanking, Mode: banking.Mode(mode), Environment: banking.Environment(env),
		AppID: appID1, Enabled: true, PublicKeySHA256: fp}
}

func created(a dom.Application) []audit.Event {
	return []audit.Event{{Action: dom.ActionCreated, Actor: audit.System, TargetType: dom.TargetType, TargetID: a.ID,
		Details: map[string]string{"name": a.Name, "mode": string(a.Mode), "environment": string(a.Environment)}}}
}

func exec(t *testing.T, db *store.DB, q string, args ...any) {
	t.Helper()
	err := db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, q, args...)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func scalar(t *testing.T, db *store.DB, q string, args ...any) string {
	t.Helper()
	var out sql.NullString
	err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, q, args...).Scan(&out)
	})
	if err != nil {
		t.Fatal(err)
	}
	return out.String
}

func connection(t *testing.T, db *store.DB, id, application, mode, env string) {
	t.Helper()
	exec(t, db, `INSERT INTO bank_connections (id, provider, application, mode, environment, account_access, institution_id, institution_name, institution_country, status, created_at, updated_at)
VALUES (?, 'enablebanking', ?, ?, ?, 'all', 'Example Bank', 'Example Bank', 'FI', 'failed', '2026-02-04T03:04:05.000000000Z', '2026-02-04T03:04:05.000000000Z')`, id, application, mode, env)
}

func TestCreateGetListAndKey(t *testing.T) {
	ctx := context.Background()
	st, db := newStore(t)
	a := app(idA, "alpha", "app", "production")
	got, err := st.Create(ctx, a, sealed1, created(a))
	if err != nil {
		t.Fatal(err)
	}
	if got.Version != 1 || !got.CreatedAt.Equal(t0) || got.SealedKey != sealed1 {
		t.Errorf("created: %+v", got)
	}
	read, err := st.Get(ctx, "alpha")
	if err != nil || read.ID != idA || read.SealedKey != sealed1 || read.BaseURL != "" || !read.Enabled || !read.KeySetAt.Equal(t0) {
		t.Errorf("get: %+v %v", read, err)
	}
	b := app(idB, "beta", "developer", "sandbox")
	b.BaseURL, b.Enabled = "https://api.example.com", false
	if _, err := st.Create(ctx, b, sealed2, created(b)); err != nil {
		t.Fatal(err)
	}
	list, err := st.List(ctx)
	if err != nil || len(list) != 2 || list[0].Name != "alpha" || list[1].Name != "beta" || list[1].BaseURL != "https://api.example.com" || list[1].Enabled {
		t.Errorf("list: %+v %v", list, err)
	}
	if _, err := st.Get(ctx, "missing"); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("get missing: %v", err)
	}
	// The key lives in integration_secrets under the ULID, never the name.
	if n := scalar(t, db, "SELECT count(*) FROM integration_secrets WHERE owner_type = 'bank_application' AND owner_key = ? AND secret_name = 'private_key'", idA); n != "1" {
		t.Errorf("sealed key rows: %s", n)
	}
	if n := scalar(t, db, "SELECT count(*) FROM audit_log WHERE action = 'bank_application.created'"); n != "2" {
		t.Errorf("created audit rows: %s", n)
	}
}

func TestCreateRules(t *testing.T) {
	ctx := context.Background()
	st, db := newStore(t)
	a := app(idA, "alpha", "app", "production")
	if _, err := st.Create(ctx, a, sealed1, nil); err == nil {
		t.Error("a create without an audit event succeeded")
	}
	if _, err := st.Create(ctx, a, sealed1, created(a)); err != nil {
		t.Fatal(err)
	}
	dup := app(idB, "alpha", "developer", "sandbox")
	if _, err := st.Create(ctx, dup, sealed2, created(dup)); !errors.Is(err, dom.ErrNameTaken) {
		t.Errorf("duplicate name: %v", err)
	}
	// A refused create leaves no key and no audit row behind.
	if n := scalar(t, db, "SELECT count(*) FROM integration_secrets WHERE owner_key = ?", idB); n != "0" {
		t.Errorf("a refused create left a key: %s", n)
	}
	if n := scalar(t, db, "SELECT count(*) FROM audit_log"); n != "1" {
		t.Errorf("audit rows: %s", n)
	}
}

func TestUpdateVersionAndKey(t *testing.T) {
	ctx := context.Background()
	st, db := newStore(t)
	a := app(idA, "alpha", "app", "production")
	if _, err := st.Create(ctx, a, sealed1, created(a)); err != nil {
		t.Fatal(err)
	}
	disable := func(cur dom.Stored, _ int) (dom.Change, error) {
		next := cur.Application
		next.Enabled = false
		return dom.Change{Application: next, Events: []audit.Event{{Action: dom.ActionUpdated, Actor: audit.System, Details: map[string]string{"name": "alpha", "mode": "app", "fields": "enabled"}}}}, nil
	}
	var vc *resource.VersionConflictError
	if _, err := st.Update(ctx, "alpha", 7, disable); !errors.As(err, &vc) || vc.Current != 1 {
		t.Errorf("stale version: %v", err)
	}
	got, err := st.Update(ctx, "alpha", 1, disable)
	if err != nil || got.Version != 2 || got.Enabled {
		t.Fatalf("update: %+v %v", got, err)
	}
	// No events: nothing changes, the version stays.
	got, err = st.Update(ctx, "alpha", 2, func(cur dom.Stored, _ int) (dom.Change, error) { return dom.Change{}, nil })
	if err != nil || got.Version != 2 {
		t.Errorf("no-op: %+v %v", got, err)
	}
	// A new sealed key replaces the old one in the same write.
	key := sealed2
	got, err = st.Update(ctx, "alpha", 2, func(cur dom.Stored, _ int) (dom.Change, error) {
		return dom.Change{Application: cur.Application, SealedKey: &key, Events: []audit.Event{{Action: dom.ActionUpdated, Actor: audit.System, Details: map[string]string{"name": "alpha", "mode": "app", "fields": "private_key"}}}}, nil
	})
	if err != nil || got.Version != 3 || got.SealedKey != sealed2 {
		t.Fatalf("key replacement: %+v %v", got, err)
	}
	if s := scalar(t, db, "SELECT sealed FROM integration_secrets WHERE owner_key = ?", idA); s != sealed2 {
		t.Errorf("stored key: %s", s)
	}
	// A refusal from decide rolls everything back.
	boom := errors.New("refused")
	if _, err := st.Update(ctx, "alpha", 3, func(dom.Stored, int) (dom.Change, error) { return dom.Change{}, boom }); !errors.Is(err, boom) {
		t.Errorf("decide error: %v", err)
	}
	if _, err := st.Update(ctx, "missing", 1, disable); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("update missing: %v", err)
	}
}

func TestConnectionsAreCountedAndBlockDelete(t *testing.T) {
	ctx := context.Background()
	st, db := newStore(t)
	a := app(idA, "alpha", "app", "production")
	if _, err := st.Create(ctx, a, sealed1, created(a)); err != nil {
		t.Fatal(err)
	}
	connection(t, db, "01JD3Y4C8V9M2Q7W5R6T0XZC01", "alpha", "app", "production")
	var seen int
	if _, err := st.Update(ctx, "alpha", 1, func(cur dom.Stored, n int) (dom.Change, error) { seen = n; return dom.Change{}, nil }); err != nil || seen != 1 {
		t.Errorf("connections seen: %d %v", seen, err)
	}
	del := func(dom.Stored) ([]audit.Event, error) {
		return []audit.Event{{Action: dom.ActionDeleted, Actor: audit.System, Details: map[string]string{"name": "alpha", "mode": "app"}}}, nil
	}
	if err := st.Delete(ctx, "alpha", 1, del); !errors.Is(err, dom.ErrInUse) {
		t.Errorf("delete with a connection: %v", err)
	}
	exec(t, db, "DELETE FROM bank_connections")
	var vc *resource.VersionConflictError
	if err := st.Delete(ctx, "alpha", 5, del); !errors.As(err, &vc) {
		t.Errorf("delete with a stale version: %v", err)
	}
	if err := st.Delete(ctx, "alpha", 1, func(dom.Stored) ([]audit.Event, error) { return nil, nil }); err == nil {
		t.Error("a delete without an audit event succeeded")
	}
	if err := st.Delete(ctx, "alpha", 1, del); err != nil {
		t.Fatal(err)
	}
	if n := scalar(t, db, "SELECT count(*) FROM integration_secrets WHERE owner_key = ?", idA); n != "0" {
		t.Errorf("the sealed key outlived the application: %s", n)
	}
	if _, err := st.Get(ctx, "alpha"); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("get after delete: %v", err)
	}
}

func TestNameAdoption(t *testing.T) {
	ctx := context.Background()
	st, db := newStore(t)
	connection(t, db, "01JD3Y4C8V9M2Q7W5R6T0XZC01", "orphan", "app", "production")
	connection(t, db, "01JD3Y4C8V9M2Q7W5R6T0XZC02", "orphan", "app", "production")
	adopted := func() string {
		return scalar(t, db, "SELECT group_concat(details, ' ') FROM audit_log WHERE action = 'bank_application.adopted'")
	}

	bad := app(idA, "orphan", "developer", "production")
	if _, err := st.Create(ctx, bad, sealed1, created(bad)); !errors.Is(err, dom.ErrNameInUse) {
		t.Fatalf("another mode: %v", err)
	}
	bad.Mode, bad.Environment = banking.Mode("app"), banking.Environment("sandbox")
	if _, err := st.Create(ctx, bad, sealed1, created(bad)); !errors.Is(err, dom.ErrNameInUse) {
		t.Fatalf("another environment: %v", err)
	}
	if n := scalar(t, db, "SELECT count(*) FROM bank_applications"); n != "0" || adopted() != "" {
		t.Fatalf("a refused create wrote rows: %s %q", n, adopted())
	}
	// A mixed set (one connection recorded another mode) is refused too.
	connection(t, db, "01JD3Y4C8V9M2Q7W5R6T0XZC03", "orphan", "developer", "production")
	ok := app(idA, "orphan", "app", "production")
	if _, err := st.Create(ctx, ok, sealed1, created(ok)); !errors.Is(err, dom.ErrNameInUse) {
		t.Fatalf("mixed connections: %v", err)
	}
	exec(t, db, "DELETE FROM bank_connections WHERE id = '01JD3Y4C8V9M2Q7W5R6T0XZC03'")
	if _, err := st.Create(ctx, ok, sealed1, created(ok)); err != nil {
		t.Fatalf("matching mode and environment: %v", err)
	}
	got := adopted()
	if !strings.Contains(got, `"connections":"2"`) || !strings.Contains(got, `"name":"orphan"`) || strings.Contains(got, appID1) {
		t.Errorf("adopted details: %s", got)
	}

	// Rename into a recorded name.
	connection(t, db, "01JD3Y4C8V9M2Q7W5R6T0XZC04", "elsewhere", "developer", "sandbox")
	b := app(idB, "beta", "app", "production")
	if _, err := st.Create(ctx, b, sealed2, created(b)); err != nil {
		t.Fatal(err)
	}
	rename := func(to string, mode banking.Mode, env banking.Environment) func(dom.Stored, int) (dom.Change, error) {
		return func(cur dom.Stored, _ int) (dom.Change, error) {
			next := cur.Application
			next.Name, next.Mode, next.Environment = to, mode, env
			return dom.Change{Application: next, Events: []audit.Event{{Action: dom.ActionUpdated, Actor: audit.System, Details: map[string]string{"name": to, "mode": string(mode), "fields": "name"}}}}, nil
		}
	}
	if _, err := st.Update(ctx, "beta", 1, rename("elsewhere", "app", "production")); !errors.Is(err, dom.ErrNameInUse) {
		t.Fatalf("rename to another mode: %v", err)
	}
	if _, err := st.Get(ctx, "beta"); err != nil {
		t.Errorf("the refused rename moved the row: %v", err)
	}
	if _, err := st.Update(ctx, "beta", 1, rename("elsewhere", "developer", "sandbox")); err != nil {
		t.Fatalf("rename adopting: %v", err)
	}
	if got := adopted(); !strings.Contains(got, `"name":"elsewhere"`) || !strings.Contains(got, `"connections":"1"`) {
		t.Errorf("adopted after rename: %s", got)
	}
	// A rename to a free name adopts nothing (the service refuses renaming an
	// application its connections use; the store only checks the new name).
	if _, err := st.Update(ctx, "orphan", 1, rename("free", "app", "production")); err != nil {
		t.Fatal(err)
	}
	if n := scalar(t, db, "SELECT count(*) FROM audit_log WHERE action = 'bank_application.adopted'"); n != "2" {
		t.Errorf("adopted events after a rename to a free name: %s", n)
	}
}

// A name held by another stored application is the plain conflict, even when
// connections record that name with a different mode (N1): the stored row is
// checked before the adoption rule.
func TestStoredNameWinsOverAdoption(t *testing.T) {
	ctx := context.Background()
	st, db := newStore(t)
	connection(t, db, "01JD3Y4C8V9M2Q7W5R6T0XZC05", "held", "developer", "sandbox")
	a := app(idA, "held", "developer", "sandbox")
	if _, err := st.Create(ctx, a, sealed1, created(a)); err != nil {
		t.Fatal(err)
	}
	dup := app(idB, "held", "app", "production")
	if _, err := st.Create(ctx, dup, sealed2, created(dup)); !errors.Is(err, dom.ErrNameTaken) {
		t.Fatalf("create over a stored name: %v", err)
	}
	other := app(idB, "other", "app", "production")
	if _, err := st.Create(ctx, other, sealed2, created(other)); err != nil {
		t.Fatal(err)
	}
	rename := func(cur dom.Stored, _ int) (dom.Change, error) {
		next := cur.Application
		next.Name = "held"
		return dom.Change{Application: next, Events: []audit.Event{{Action: dom.ActionUpdated, Actor: audit.System, Details: map[string]string{"name": "held", "fields": "name"}}}}, nil
	}
	if _, err := st.Update(ctx, "other", 1, rename); !errors.Is(err, dom.ErrNameTaken) {
		t.Fatalf("rename onto a stored name: %v", err)
	}
	if n := scalar(t, db, "SELECT count(*) FROM audit_log WHERE action = 'bank_application.adopted'"); n != "1" { // the first create adopted the one connection; the refusals added none
		t.Errorf("adopted events: %s", n)
	}
}

// GetByID reads a row by identifier, ConnectionsDiffering counts connections
// that record the name with another mode or environment, and DeleteByID
// removes a row without the connection check (C-S7c-shadow).
func TestByIDReadDifferingAndDelete(t *testing.T) {
	ctx := context.Background()
	st, db := newStore(t)
	a := app(idA, "alpha", "app", "production")
	if _, err := st.Create(ctx, a, sealed1, created(a)); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetByID(ctx, idA)
	if err != nil || got.Name != "alpha" || got.SealedKey != sealed1 {
		t.Fatalf("GetByID: %+v %v", got, err)
	}
	if _, err := st.GetByID(ctx, idB); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("GetByID of an unknown id: %v", err)
	}
	connection(t, db, "01JD3Y4C8V9M2Q7W5R6T0XZC01", "alpha", "app", "production")
	if n, err := st.ConnectionsDiffering(ctx, a); err != nil || n != 0 {
		t.Errorf("matching connections differ: %d %v", n, err)
	}
	connection(t, db, "01JD3Y4C8V9M2Q7W5R6T0XZC02", "alpha", "developer", "production")
	connection(t, db, "01JD3Y4C8V9M2Q7W5R6T0XZC03", "alpha", "app", "sandbox")
	connection(t, db, "01JD3Y4C8V9M2Q7W5R6T0XZC04", "other", "developer", "sandbox")
	if n, err := st.ConnectionsDiffering(ctx, a); err != nil || n != 2 {
		t.Errorf("differing connections: %d %v", n, err)
	}
	del := func(cur dom.Stored) ([]audit.Event, error) {
		return []audit.Event{{Action: dom.ActionDeleted, Actor: audit.System, Details: map[string]string{"name": cur.Name, "mode": string(cur.Mode)}}}, nil
	}
	var vc *resource.VersionConflictError
	if err := st.DeleteByID(ctx, idA, 4, "app", "production", del); !errors.As(err, &vc) {
		t.Errorf("stale version: %v", err)
	}
	if err := st.DeleteByID(ctx, idB, 1, "app", "production", del); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("unknown id: %v", err)
	}
	// A slot of another mode: the connections recording the row's own mode
	// and environment are the row's, so the delete refuses (C-S7d).
	if err := st.DeleteByID(ctx, idA, 1, "developer", "production", del); !errors.Is(err, dom.ErrInUse) {
		t.Errorf("row's own connections: %v", err)
	}
	// Same mode and environment as the slot: ownership is ambiguous, so the
	// delete goes through although connections record the name.
	if err := st.DeleteByID(ctx, idA, 1, "app", "production", del); err != nil {
		t.Fatalf("DeleteByID: %v", err)
	}
	if n := scalar(t, db, "SELECT count(*) FROM integration_secrets WHERE owner_key = ?", idA); n != "0" {
		t.Errorf("sealed key left: %s", n)
	}
	if n := scalar(t, db, "SELECT count(*) FROM bank_connections"); n != "4" {
		t.Errorf("connections changed: %s", n)
	}
}

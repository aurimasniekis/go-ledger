package settings_test

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
	settingsstore "github.com/aurimasniekis/go-ledger/internal/store/settings"
)

type secretRow struct{ ownerType, ownerKey, name, sealed, setAt, setBy string }

func secretRows(t *testing.T, db *store.DB) []secretRow {
	t.Helper()
	var out []secretRow
	err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT owner_type, owner_key, secret_name, sealed, set_at, set_by_kind || coalesce(set_by_user, '') FROM integration_secrets ORDER BY owner_type, owner_key, secret_name")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var r secretRow
			if err := rows.Scan(&r.ownerType, &r.ownerKey, &r.name, &r.sealed, &r.setAt, &r.setBy); err != nil {
				return err
			}
			out = append(out, r)
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// Secrets through the SQLite store: sealed in integration_secrets (never in
// setting_groups or the audit log), opened again by a reopened service with
// the same key, bound to their row, and reported unreadable under another key.
func TestSecretsRoundTrip(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	st := settingsstore.New(db, store.NewAuditLog(db), func() time.Time { return t0 }, nil)
	kek := "kek-one-" + sentinel
	user := audit.Actor{Kind: audit.ActorUser, UserID: "01JD3Y4C8V9M2Q7W5R6T0XZBNA"}
	svc, err := settings.Open(ctx, base(t, map[string]string{}), st, settings.Options{KEK: kek})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Update(ctx, user, "oidc", 1, patch("client_secret", `"`+sentinel+`"`, "clock_skew", `"45s"`)); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Update(ctx, user, "decision_providers.openai", 1, patch("api_key", `"openai-`+sentinel+`"`)); err != nil {
		t.Fatal(err)
	}
	rows := secretRows(t, db)
	if len(rows) != 2 || rows[0].ownerType != "decision_provider" || rows[0].ownerKey != "openai" || rows[0].name != "api_key" ||
		rows[1].ownerType != "setting_group" || rows[1].ownerKey != "oidc" || rows[1].setBy != "user01JD3Y4C8V9M2Q7W5R6T0XZBNA" {
		t.Fatalf("rows = %+v", rows)
	}
	all := dump(t, db)
	for _, r := range rows {
		all += r.sealed
	}
	if strings.Contains(all, sentinel) {
		t.Fatal("a plain secret reached the database")
	}
	var details []string
	for _, a := range auditRows(t, db) {
		details = append(details, a.action+" "+a.targetID+" "+a.details)
	}
	want := []string{
		`settings.updated oidc {"fields":"clock_skew","group":"oidc"}`,
		`integration_secret.set oidc {"owner":"oidc","owner_type":"setting_group","secret":"client_secret"}`,
		`integration_secret.set decision_providers.openai {"owner":"openai","owner_type":"decision_provider","secret":"api_key"}`,
	}
	if strings.Join(details, "\n") != strings.Join(want, "\n") {
		t.Errorf("audit:\n%s", strings.Join(details, "\n"))
	}
	reopened, err := settings.Open(ctx, base(t, map[string]string{}), st, settings.Options{KEK: kek})
	if err != nil {
		t.Fatal(err)
	}
	snap := reopened.Snapshot()
	if v, err := snap.Secret("auth.oidc.client_secret"); err != nil || v != sentinel {
		t.Errorf("reopened: %v", err)
	}
	if v, _ := snap.Secret("decisions.providers.openai.api_key"); v != "openai-"+sentinel {
		t.Error("reopened decision provider key differs")
	}
	if info := snap.SecretInfo("auth.oidc.client_secret"); !info.SetAt.Equal(t0) || info.Source != "api" {
		t.Errorf("info = %+v", info)
	}
	// A sealed value moved to another row does not open there.
	err = db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE integration_secrets SET sealed = (SELECT sealed FROM integration_secrets WHERE owner_key = 'openai') WHERE owner_key = 'oidc'")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	moved, err := settings.Open(ctx, base(t, map[string]string{}), st, settings.Options{KEK: kek})
	if err != nil {
		t.Fatal(err)
	}
	var ue *reg.SecretUnreadableError
	if _, err := moved.Snapshot().Secret("auth.oidc.client_secret"); !errors.As(err, &ue) {
		t.Errorf("a value moved to another row opened: %v", err)
	}
}

// ledger settings reseal (ADR-0066 point 12): every value is sealed again
// with the configured key in one transaction; running it again changes
// nothing; a value that opens with neither key refuses the whole run.
func TestReseal(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	st := settingsstore.New(db, store.NewAuditLog(db), func() time.Time { return t0 }, nil)
	oldKEK, newKEK := "old-"+sentinel, "new-"+sentinel
	svc, err := settings.Open(ctx, base(t, map[string]string{}), st, settings.Options{KEK: oldKEK})
	if err != nil {
		t.Fatal(err)
	}
	for _, g := range []string{"oidc", "decision_providers.anthropic"} {
		name := "client_secret"
		if g != "oidc" {
			name = "api_key"
		}
		if _, err := svc.Update(ctx, audit.System, g, 1, patch(name, `"`+g+"-"+sentinel+`"`)); err != nil {
			t.Fatal(err)
		}
	}
	before := secretRows(t, db)
	nAudit := len(auditRows(t, db))

	// Under the new key, both are unreadable until resealed.
	if s, _ := settings.Open(ctx, base(t, map[string]string{}), st, settings.Options{KEK: newKEK}); !s.Snapshot().SecretInfo("auth.oidc.client_secret").Unreadable {
		t.Fatal("the old value opened with the new key")
	}
	res, err := settings.Reseal(ctx, st, oldKEK, newKEK)
	if err != nil || res.Resealed != 2 || res.Current != 0 {
		t.Fatalf("reseal: %+v %v", res, err)
	}
	after := secretRows(t, db)
	for i := range after {
		if after[i].sealed == before[i].sealed || after[i].setAt != before[i].setAt || after[i].setBy != before[i].setBy {
			t.Errorf("row %d: sealed changed %v, set_at/set_by kept %v", i, after[i].sealed != before[i].sealed, after[i].setAt == before[i].setAt)
		}
	}
	ar := auditRows(t, db)
	if len(ar) != nAudit+1 || ar[len(ar)-1].action != "integration_secret.resealed" || ar[len(ar)-1].details != `{"count":"2"}` ||
		ar[len(ar)-1].actor != "system" || ar[len(ar)-1].targetType != "integration_secrets" {
		t.Errorf("audit: %+v", ar[len(ar)-1])
	}
	s, err := settings.Open(ctx, base(t, map[string]string{}), st, settings.Options{KEK: newKEK})
	if err != nil {
		t.Fatal(err)
	}
	if v, err := s.Snapshot().Secret("auth.oidc.client_secret"); err != nil || v != "oidc-"+sentinel {
		t.Errorf("after reseal: %v", err)
	}
	if s.Snapshot().Group("oidc").Version != 2 || s.Snapshot().Group("decision_providers.anthropic").Version != 2 {
		t.Error("a reseal bumped an owner's version")
	}
	// Idempotent: everything already opens with the configured key.
	if res, err := settings.Reseal(ctx, st, oldKEK, newKEK); err != nil || res.Resealed != 0 || res.Current != 2 || len(auditRows(t, db)) != nAudit+1 {
		t.Errorf("second run: %+v %v", res, err)
	}
	// A value that opens with neither key refuses the whole run, naming
	// owners and secret names only, and changes nothing.
	third := "third-" + sentinel
	svc3, err := settings.Open(ctx, base(t, map[string]string{}), st, settings.Options{KEK: third})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc3.Update(ctx, audit.System, "decision_providers.openai", 1, patch("api_key", `"x-`+sentinel+`"`)); err != nil {
		t.Fatal(err)
	}
	snapshot := secretRows(t, db)
	_, err = settings.Reseal(ctx, st, "old-"+sentinel, "fourth-"+sentinel)
	var ue *settings.UnopenableError
	if !errors.As(err, &ue) || len(ue.Secrets) != 3 || strings.Contains(err.Error(), sentinel) ||
		!strings.Contains(err.Error(), "decision_provider|openai|api_key") {
		t.Fatalf("refusal: %v", err)
	}
	if got := secretRows(t, db); len(got) != len(snapshot) || got[0].sealed != snapshot[0].sealed || got[2].sealed != snapshot[2].sealed {
		t.Error("a refused reseal changed something")
	}
	if _, err := settings.Reseal(ctx, st, "", newKEK); err == nil {
		t.Error("a reseal without the old key ran")
	}
}

// The AAD binds a value to its owner key as well as its owner type: the
// sealed value of one decision provider copied onto another (the same owner
// type, so the same derived key) does not open there.
func TestSecretCopiedToSameOwnerTypeDoesNotOpen(t *testing.T) {
	ctx := context.Background()
	db := openDB(t)
	st := settingsstore.New(db, store.NewAuditLog(db), func() time.Time { return t0 }, nil)
	kek := "kek-same-type-" + sentinel
	svc, err := settings.Open(ctx, base(t, map[string]string{}), st, settings.Options{KEK: kek})
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"openai", "anthropic"} {
		if _, err := svc.Update(ctx, audit.System, "decision_providers."+p, 1, patch("api_key", `"`+p+"-"+sentinel+`"`)); err != nil {
			t.Fatal(err)
		}
	}
	err = db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE integration_secrets SET sealed = (SELECT sealed FROM integration_secrets WHERE owner_key = 'openai') WHERE owner_key = 'anthropic'")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	re, err := settings.Open(ctx, base(t, map[string]string{}), st, settings.Options{KEK: kek})
	if err != nil {
		t.Fatal(err)
	}
	var ue *reg.SecretUnreadableError
	if _, err := re.Snapshot().Secret("decisions.providers.anthropic.api_key"); !errors.As(err, &ue) {
		t.Errorf("the openai value opened as the anthropic one: %v", err)
	}
	if v, err := re.Snapshot().Secret("decisions.providers.openai.api_key"); err != nil || v != "openai-"+sentinel {
		t.Errorf("the original no longer opens: %v", err)
	}
}

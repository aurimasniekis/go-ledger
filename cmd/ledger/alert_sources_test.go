package main

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/jobs"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
	jobstore "github.com/aurimasniekis/go-ledger/internal/store/jobs"
)

// The pass after a bank refresh is kept as one that followed a refresh.
func TestAlertPassAfterARefresh(t *testing.T) {
	f := newAPIFixture(t)
	r := newAlertRunner(config.Alerts{}, f.db, store.NewAuditLog(f.db), nil, mustParts(t, f.db, store.NewAuditLog(f.db)), bankfacts.New(f.db, nil), calendar.FixedZone(calendar.MustLoadZone("UTC")), nil, nil)
	r.runner = f.runner
	if _, _, err := r.det.Store.Raise(context.Background(), audit.System, alerts.Condition{Kind: alerts.KindBudgetOver, ObjectType: alerts.ObjectBudget, ObjectID: "b", Key: "k", Message: "gone"}); err != nil {
		t.Fatal(err)
	}
	r.AfterRefresh(context.Background())
	runs := f.jobCall(t, "GET", "/jobs/alerts/runs", "", 200)["items"].([]any)
	if len(runs) != 1 || runs[0].(map[string]any)["trigger"] != "refresh" {
		t.Errorf("%v", runs)
	}
}

// Every read of the detectors runs against the real stores, and the ones that
// read the tables of other features find what is there.
func TestAlertDetectorsReadTheStores(t *testing.T) {
	db := alertTestDB(t)
	al := store.NewAuditLog(db)
	parts, err := buildAPI(db, al, testAuthConfig(), testKEK, auth.NewArgon2id(cheapParams, 4), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Alerts{}
	r := newAlertRunner(cfg, db, al, nil, parts, bankfacts.New(db, nil), calendar.FixedZone(calendar.MustLoadZone("UTC")), nil, nil)
	r.det.Jobs = alertJobs{jobs.New(context.Background(), jobstore.New(db), nil, nil)}
	set := alertSettings(cfg)
	for k, s := range set {
		s.Enabled = true
		set[k] = s
	}
	r.det.Settings = func() alerts.Settings { return set }
	r.det.Zone = calendar.MustLoadZone("UTC")
	r.det.Today = func() (calendar.Date, error) { return r.det.Zone.Today(time.Now()) }
	const id = "01JZ000000000000000000000P"
	now := "2026-01-01T00:00:00.000000000Z"
	if err := db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO commitment_proposals (id, series_key, name, amount, currency, every_months, looks_like, origin, created_at, updated_at)"+
			" VALUES (?, 'k', 'n', '9.99', 'EUR', 1, 'subscription', 'model', ?, ?)", id, now, now)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	rep, err := r.det.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rep.Raised == 0 {
		t.Error("the open proposal raised nothing")
	}
	for _, k := range alerts.Kinds() {
		// The assistant is wired by serve.
		want := k != alerts.KindAssistantStopped
		if r.det.Available(k) != want {
			t.Errorf("%s available %v", k, !want)
		}
		if want && r.det.LastChecked(k).IsZero() {
			t.Errorf("%s was not checked", k)
		}
	}
}

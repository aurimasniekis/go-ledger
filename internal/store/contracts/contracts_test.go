package contracts_test

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/contracts"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	commitmentstore "github.com/aurimasniekis/go-ledger/internal/store/commitments"
	contractstore "github.com/aurimasniekis/go-ledger/internal/store/contracts"
)

var alice = audit.Actor{Kind: audit.ActorUser, UserID: "01JD3Y4C8V9M2Q7W5R6T0XZBNA"}

func TestSetReadDelete(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "ledger.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	clock := func() time.Time { return time.Date(2026, 12, 28, 9, 0, 0, 0, time.UTC) }
	log := store.NewAuditLog(db)
	end := calendar.MustDate(2029, time.October, 5)
	c, err := commitmentstore.New(db, log, clock, nil).Create(ctx, alice, commitments.Fields{Name: "Car lease", Kind: commitments.KindSubscription,
		Amount: money.MustParse("312.40", "EUR"), Schedule: commitments.Schedule{Version: 1, Frequency: commitments.FrequencyMonthly, Interval: 1, Day: 5},
		StartDate: calendar.MustDate(2025, time.November, 5), EndDate: &end})
	if err != nil {
		t.Fatal(err)
	}
	s := contractstore.New(db, log, clock)
	f := contracts.Fields{Kind: contracts.KindLease, SignedOn: calendar.MustDate(2025, time.October, 28), PaidBeforeCount: 2,
		Deposit: money.MustParse("2400.00", "EUR"), PaidBefore: money.MustParse("624.80", "EUR")}
	got, err := s.Set(ctx, alice, c.ID, 0, f)
	if err != nil {
		t.Fatal(err)
	}
	if got.Version != 1 || got.Kind != f.Kind || got.SignedOn != f.SignedOn || got.PaidBeforeCount != 2 ||
		got.Deposit.Amount().String() != "2400.00" || got.PaidBefore.Amount().String() != "624.80" || got.Total.IsValid() || got.Final.IsValid() {
		t.Fatalf("stored %+v", got)
	}
	var stale *resource.VersionConflictError
	if _, err := s.Set(ctx, alice, c.ID, 0, f); !errors.As(err, &stale) || stale.Current != 1 {
		t.Fatalf("a second create: %v", err)
	}
	f.Deposit, f.Total = money.Money{}, money.MustParse("17400.00", "EUR")
	if got, err = s.Set(ctx, alice, c.ID, 1, f); err != nil || got.Version != 2 || got.Deposit.IsValid() || !got.Total.IsValid() {
		t.Fatalf("replace: %v %+v", err, got)
	}
	all, err := s.List(ctx)
	if err != nil || len(all) != 1 || all[c.ID].Version != 2 {
		t.Fatalf("list: %v %+v", err, all)
	}
	if err := s.Delete(ctx, alice, c.ID, 1); !errors.As(err, &stale) {
		t.Errorf("stale delete: %v", err)
	}
	if err := s.Delete(ctx, alice, c.ID, 2); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Get(ctx, c.ID); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("after delete: %v", err)
	}
}

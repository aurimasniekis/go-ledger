package budgets_test

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/budgets"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	org "github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	budgetstore "github.com/aurimasniekis/go-ledger/internal/store/budgets"
	orgstore "github.com/aurimasniekis/go-ledger/internal/store/organisation"
)

var alice = audit.Actor{Kind: audit.ActorUser, UserID: "01JD3Y4C8V9M2Q7W5R6T0XZBNA"}

func month(s string) calendar.YearMonth {
	m, err := calendar.ParseYearMonth(s)
	if err != nil {
		panic(err)
	}
	return m
}

func eur(s string) money.Money { return money.MustParse(s, "EUR") }

func setup(t *testing.T) (context.Context, *budgetstore.Store, *orgstore.Store, org.Definition) {
	t.Helper()
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "ledger.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	clock := func() time.Time { return time.Date(2026, 12, 28, 9, 0, 0, 0, time.UTC) }
	log := store.NewAuditLog(db)
	orgs := orgstore.New(db, log, clock, nil)
	food, err := orgs.CreateDefinition(ctx, alice, org.KindCategory, org.Fields{Name: "Food"})
	if err != nil {
		t.Fatal(err)
	}
	return ctx, budgetstore.New(db, log, clock, nil), orgs, food
}

// TestHistory: a change applies from its month on, so earlier months keep
// their amount.
func TestHistory(t *testing.T) {
	ctx, s, _, food := setup(t)
	b, err := s.Create(ctx, alice, budgets.New{Target: budgets.Target{CategoryID: food.ID}, From: month("2026-12"), Amount: eur("400.00")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Create(ctx, alice, budgets.New{Target: b.Target, From: month("2027-02"), Amount: eur("1.00")}); !errors.Is(err, budgets.ErrExists) {
		t.Errorf("a second budget: %v", err)
	}
	b, err = s.SetAmount(ctx, alice, b.ID, b.Version, month("2027-01"), eur("450.00"), nil)
	if err != nil {
		t.Fatal(err)
	}
	for m, want := range map[string]string{"2026-12": "400.00", "2027-01": "450.00", "2027-06": "450.00"} {
		if a, ok := b.In(month(m)); !ok || a.Amount().String() != want {
			t.Errorf("%s: %v %v, want %s", m, a, ok, want)
		}
	}
	if _, ok := b.In(month("2026-11")); ok {
		t.Error("a budget before it started")
	}
	// Ending it drops what came after.
	b, err = s.SetAmount(ctx, alice, b.ID, b.Version, month("2027-01"), money.Money{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := b.In(month("2027-03")); ok {
		t.Error("an ended budget still applies")
	}
	got, err := s.List(ctx)
	if err != nil || len(got) != 1 || len(got[0].Amounts) != 2 {
		t.Fatalf("list: %v %+v", err, got)
	}
}

// TestOtherCurrencyRefused: the schema alone would take an amount in another
// currency than the budget's; the store does not.
func TestOtherCurrencyRefused(t *testing.T) {
	ctx, s, _, food := setup(t)
	b, err := s.Create(ctx, alice, budgets.New{Target: budgets.Target{CategoryID: food.ID}, From: month("2026-12"), Amount: eur("400.00")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetAmount(ctx, alice, b.ID, b.Version, month("2027-01"), money.MustParse("400.00", "USD"), nil); !errors.Is(err, budgets.ErrCurrency) {
		t.Fatalf("another currency: %v", err)
	}
	got, err := s.Get(ctx, b.ID)
	if err != nil || got.Version != b.Version || len(got.Amounts) != 1 {
		t.Fatalf("changed by a refusal: %v %+v", err, got)
	}
}

// TestKeepsItsTarget: a category with a budget cannot be deleted until the
// budget is.
func TestKeepsItsTarget(t *testing.T) {
	ctx, s, orgs, food := setup(t)
	if _, err := s.Create(ctx, alice, budgets.New{Target: budgets.Target{CategoryID: "01JD3Y4C8V9M2Q7W5R6T0XZBNB"}, From: month("2026-12"), Amount: eur("1.00")}); !errors.Is(err, budgets.ErrUnknownTarget) {
		t.Errorf("unknown category: %v", err)
	}
	b, err := s.Create(ctx, alice, budgets.New{Target: budgets.Target{CategoryID: food.ID}, From: month("2026-12"), Amount: eur("400.00")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := orgs.DeleteDefinition(ctx, alice, org.KindCategory, food.ID, food.Version, ""); !errors.Is(err, org.ErrHasBudget) {
		t.Fatalf("delete a category with a budget: %v", err)
	}
	var stale *resource.VersionConflictError
	if err := s.Delete(ctx, alice, b.ID, b.Version+1); !errors.As(err, &stale) {
		t.Errorf("stale delete: %v", err)
	}
	if err := s.Delete(ctx, alice, b.ID, b.Version); err != nil {
		t.Fatal(err)
	}
	if _, err := orgs.DeleteDefinition(ctx, alice, org.KindCategory, food.ID, food.Version, ""); err != nil {
		t.Fatal(err)
	}
}

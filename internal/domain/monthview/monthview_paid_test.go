package monthview_test

import (
	"context"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

type kinds map[string]commitments.Kind

func (k kinds) Get(_ context.Context, id string) (commitments.Commitment, error) {
	return commitments.Commitment{ID: id, Fields: commitments.Fields{Name: "name-" + id, Kind: k[id]}}, nil
}

// TestMonthKindPaidAndUpcoming covers ADR-0096: each row's commitment kind,
// the paid date and its evidence (a bank match, a manual payment, a "paid"
// override, an "unpaid" override), and the upcoming total per currency:
// still due and not overdue, so upcoming + overdue = outstanding.
func TestMonthKindPaidAndUpcoming(t *testing.T) {
	month, _ := calendar.ParseYearMonth("2026-11")
	today := date(t, "2026-11-10")
	upd := time.Date(2026, 11, 1, 8, 0, 0, 0, time.UTC)
	mk := func(id, commitment, due, amt, cur string) occurrences.Occurrence {
		return occurrences.Occurrence{ID: id, CommitmentID: commitment, Month: month, DueDate: date(t, due), Amount: mustMoney(t, amt, cur), Version: 1, UpdatedAt: upd}
	}
	occ := []occurrences.Occurrence{
		mk("o1", "rent", "2026-11-02", "800.00", "EUR"),  // two bank matches: paid
		mk("o2", "vps", "2026-11-05", "10.00", "EUR"),    // overdue
		mk("o3", "dom", "2026-11-08", "12.00", "USD"),    // manual payment: paid
		mk("o4", "gym", "2026-11-10", "20.00", "EUR"),    // due today, partially paid: upcoming remainder
		mk("o5", "news", "2026-11-28", "5.00", "USD"),    // upcoming
		mk("o6", "loan", "2026-11-03", "30.00", "EUR"),   // paid evidence, "unpaid" override: overdue
		mk("o7", "cloud", "2026-11-20", "7.50", "EUR"),   // "paid" override over evidence in USD
		mk("o8", "cloud", "2026-11-25", "100.00", "EUR"), // cancelled: in no total
	}
	cancelled := upd
	occ[7].CancelledAt = &cancelled
	bank := func(id, occ, amt, d string) payments.Evidence {
		return payments.Evidence{Kind: payments.EvidenceBankTransaction, ID: id, OccurrenceID: occ, Amount: mustMoney(t, amt, "EUR"), Date: date(t, d),
			Bank: &payments.BankFacts{TransactionID: "tx-" + id, BookingDate: date(t, d), Description: "RENT", DescriptionKnown: true}}
	}
	manual := func(id, occ, amt, cur, d string) payments.Evidence {
		return payments.Evidence{Kind: payments.EvidenceManual, ID: id, OccurrenceID: occ, Amount: mustMoney(t, amt, cur), Date: date(t, d)}
	}
	f := facts{by: map[string]payments.Facts{
		"o1": {Evidence: []payments.Evidence{bank("m1", "o1", "300.00", "2026-11-01"), bank("m2", "o1", "500.00", "2026-11-03")}},
		"o3": {Evidence: []payments.Evidence{manual("p3", "o3", "12.00", "USD", "2026-11-07")}},
		"o4": {Evidence: []payments.Evidence{manual("p4", "o4", "5.00", "EUR", "2026-11-09")}},
		"o6": {Evidence: []payments.Evidence{manual("p6", "o6", "30.00", "EUR", "2026-11-03")},
			Override: &payments.Override{ID: "x6", OccurrenceID: "o6", Status: payments.OverrideUnpaid, Reason: "bounced"}},
		"o7": {Evidence: []payments.Evidence{manual("p7a", "o7", "8.00", "USD", "2026-11-04"), manual("p7b", "o7", "1.00", "USD", "2026-11-06")},
			Override: &payments.Override{ID: "x7", OccurrenceID: "o7", Status: payments.OverridePaid, Reason: "paid in dollars"}},
	}}
	cs := kinds{"rent": commitments.KindService, "vps": commitments.KindServer, "dom": commitments.KindDomain, "gym": commitments.KindSubscription,
		"news": commitments.KindSubscription, "loan": commitments.KindDebtRepayment, "cloud": commitments.KindServer}
	s, err := monthview.Service{Occurrences: fakeOcc{items: occ}, Payments: f, Commitments: cs}.Month(context.Background(), month, today)
	if err != nil {
		t.Fatal(err)
	}
	rows := map[string]monthview.Row{}
	for _, r := range s.Rows {
		rows[r.Occurrence.ID] = r
		if r.CommitmentKind != cs[r.Occurrence.CommitmentID] {
			t.Errorf("%s kind: %q", r.Occurrence.ID, r.CommitmentKind)
		}
	}
	// The latest bank match dates the rent; its bank facts ride along.
	if p := rows["o1"].Paid; p == nil || p.Date != date(t, "2026-11-03") || p.Evidence.ID != "m2" || p.Evidence.Bank == nil || p.Evidence.Bank.Description != "RENT" || p.ByOverride {
		t.Errorf("o1 paid: %+v", p)
	}
	if p := rows["o3"].Paid; p == nil || p.Date != date(t, "2026-11-07") || p.Evidence.Kind != payments.EvidenceManual || p.Evidence.Bank != nil || p.ByOverride {
		t.Errorf("o3 paid: %+v", p)
	}
	// No evidence in EUR: the latest piece overall, and the override says so.
	if p := rows["o7"].Paid; p == nil || p.Date != date(t, "2026-11-06") || p.Evidence.ID != "p7b" || !p.ByOverride {
		t.Errorf("o7 paid: %+v", p)
	}
	for _, id := range []string{"o2", "o4", "o5", "o6", "o8"} {
		if rows[id].Paid != nil {
			t.Errorf("%s (%s) has a paid date: %+v", id, rows[id].State.Status, rows[id].Paid)
		}
	}
	if len(s.Totals) != 2 {
		t.Fatalf("totals: %+v", s.Totals)
	}
	eur, usd := s.Totals[0], s.Totals[1]
	// EUR: overdue o2 10.00 + o6 30.00; upcoming o4's remainder 15.00 (due
	// today is not overdue); o1 and o7 paid; o8 cancelled.
	if eur.Outstanding.String() != "55.00 EUR" || eur.Overdue.String() != "40.00 EUR" || eur.Upcoming.String() != "15.00 EUR" || eur.OverdueCount != 2 || eur.UpcomingCount != 1 {
		t.Errorf("EUR: outstanding %s overdue %s upcoming %s (%d, %d)", eur.Outstanding, eur.Overdue, eur.Upcoming, eur.OverdueCount, eur.UpcomingCount)
	}
	if usd.Outstanding.String() != "5.00 USD" || usd.Overdue.String() != "0.00 USD" || usd.Upcoming.String() != "5.00 USD" || usd.UpcomingCount != 1 {
		t.Errorf("USD: outstanding %s overdue %s upcoming %s", usd.Outstanding, usd.Overdue, usd.Upcoming)
	}
	for _, tot := range s.Totals {
		sum, err := tot.Upcoming.Add(tot.Overdue)
		if err != nil || sum.String() != tot.Outstanding.String() {
			t.Errorf("%s: upcoming + overdue = %s, outstanding %s", tot.Currency.Code(), sum, tot.Outstanding)
		}
	}
}

// TestMonthUpcomingSkipsNotRecorded: an occurrence due before its commitment
// was created owes nothing here (D38 1a), so it is neither overdue nor
// upcoming.
func TestMonthUpcomingSkipsNotRecorded(t *testing.T) {
	month, _ := calendar.ParseYearMonth("2026-11")
	o := occurrences.Occurrence{ID: "o1", CommitmentID: "c", Month: month, DueDate: date(t, "2026-11-02"), Amount: mustMoney(t, "9.00", "EUR"), Version: 1}
	f := facts{by: map[string]payments.Facts{"o1": {CommitmentCreatedOn: date(t, "2026-11-05")}}}
	s, err := monthview.Service{Occurrences: fakeOcc{items: []occurrences.Occurrence{o}}, Payments: f}.Month(context.Background(), month, date(t, "2026-11-10"))
	if err != nil {
		t.Fatal(err)
	}
	if tot := s.Totals[0]; tot.Upcoming.String() != "0.00 EUR" || tot.UpcomingCount != 0 || tot.Overdue.String() != "0.00 EUR" || s.Rows[0].CommitmentKind != "" {
		t.Errorf("not recorded: %+v", tot)
	}
}

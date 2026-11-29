package automatch

import (
	"context"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
)

type fakeAssist struct {
	pick  func(Question) (Pick, bool)
	asked []Question
}

func (f *fakeAssist) Choose(_ context.Context, q Question) (Pick, bool) {
	f.asked = append(f.asked, q)
	return f.pick(q)
}

func assistRun(t *testing.T, a Assist, snap Snapshot) (*fakeStore, Result) {
	t.Helper()
	st := &fakeStore{snap: snap}
	e := New(st, Options{Assist: a, Today: func(context.Context) (calendar.Date, error) { return date("2026-10-28"), nil }})
	res, err := e.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return st, res
}

func ambiguousSnap() Snapshot {
	tx := booked("t1", "-50.00", "2026-10-03", "ACME TELECOM")
	tx.Description, tx.Counterparty = "ACME TELECOM", "SENTINEL-COUNTERPARTY"
	return Snapshot{
		Transactions: []Transaction{tx, booked("t2", "-800.00", "2026-10-02", "")},
		Occurrences:  []Occurrence{occ("o1", "Mobile", "50.00", "2026-10-03"), occ("o2", "Broadband", "50.00", "2026-10-04"), occ("o3", "Rent", "800.00", "2026-10-01")},
	}
}

func TestAssistTurnsPickIntoModelSuggestionOnly(t *testing.T) {
	a := &fakeAssist{pick: func(q Question) (Pick, bool) {
		return Pick{OccurrenceID: "o2", Provider: "typesafe", Model: "jev-1.14.0", Confidence: "0.82"}, true
	}}
	st, res := assistRun(t, a, ambiguousSnap())
	if st.origins["t1>o2"] != matches.OriginModel || st.origins["t1>o1"] != matches.OriginAutoRule {
		t.Errorf("origins %v", st.origins)
	}
	// The exact, unambiguous payment is still the engine's own confirmation, never asked about.
	if st.origins["t2>o3"] != matches.OriginAutoRule || len(a.asked) != 1 {
		t.Errorf("origins %v, asked %d", st.origins, len(a.asked))
	}
	for _, c := range st.calls {
		if strings.Contains(c, "confirmed:t1") {
			t.Errorf("an ambiguous payment was confirmed: %v", st.calls)
		}
	}
	if res.Confirmed != 1 || res.Suggested != 2 {
		t.Errorf("result %+v", res)
	}
	// Only the description and the candidates' names are offered.
	q := a.asked[0]
	if q.Description != "ACME TELECOM" || len(q.Candidates) != 2 || q.Candidates[0].Name != "Mobile" {
		t.Errorf("question %+v", q)
	}
	if strings.Contains(strings.Join([]string{q.Description, q.Candidates[0].Name, q.Candidates[1].Name}, " "), "SENTINEL") {
		t.Error("counterparty reached the assist")
	}
}

func TestAssistNoAnswerLeavesRuleSuggestions(t *testing.T) {
	for name, pick := range map[string]func(Question) (Pick, bool){
		"failure or none": func(Question) (Pick, bool) { return Pick{}, false },
		"unknown pick":    func(Question) (Pick, bool) { return Pick{OccurrenceID: "elsewhere"}, true },
	} {
		t.Run(name, func(t *testing.T) {
			st, res := assistRun(t, &fakeAssist{pick: pick}, ambiguousSnap())
			if st.origins["t1>o1"] != matches.OriginAutoRule || st.origins["t1>o2"] != matches.OriginAutoRule {
				t.Errorf("origins %v", st.origins)
			}
			if res.Suggested != 2 {
				t.Errorf("result %+v", res)
			}
		})
	}
}

func TestAssistIsBounded(t *testing.T) {
	var snap Snapshot
	for i := range MaxAssistQuestions + 5 {
		id := string(rune('a'+i%26)) + string(rune('a'+i/26))
		snap.Transactions = append(snap.Transactions, booked("t"+id, "-50.00", "2026-10-03", ""))
	}
	snap.Occurrences = []Occurrence{occ("o1", "Mobile", "50.00", "2026-10-03"), occ("o2", "Broadband", "50.00", "2026-10-04")}
	a := &fakeAssist{pick: func(Question) (Pick, bool) { return Pick{}, false }}
	assistRun(t, a, snap)
	if len(a.asked) != MaxAssistQuestions {
		t.Errorf("asked %d, want %d", len(a.asked), MaxAssistQuestions)
	}
}

func TestNoAssistIsUnchanged(t *testing.T) {
	st, _ := assistRun(t, nil, ambiguousSnap())
	for k, o := range st.origins {
		if o != matches.OriginAutoRule {
			t.Errorf("%s has origin %s", k, o)
		}
	}
}

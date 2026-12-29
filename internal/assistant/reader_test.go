package assistant

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/aurimasniekis/go-x/claude/headless/headlesstest"

	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// memBook hands out waiting transactions and keeps what was recorded.
type memBook struct {
	memDesk
	waiting int
	next    int
	again   bool
	used    Used
	sizes   []int
	ended   []Outcome
	err     error
}

func (b *memBook) Used(context.Context) (Used, error) { return b.used, b.err }

func (b *memBook) Next(_ context.Context, n int) (Batch, error) {
	batch := testBatch()
	batch.Transactions = nil
	for i := 0; i < n && b.next < b.waiting; i++ {
		b.next++
		id := b.next
		if b.again {
			id = 1
		}
		batch.Transactions = append(batch.Transactions, Transaction{ID: fmt.Sprintf("REAL-%d", id), Text: "Fresh Market", Amount: money.MustParse("-1.00", "EUR")})
	}
	return batch, nil
}

func (b *memBook) Begin(_ context.Context, _ Start, batch Batch) (string, Desk, error) {
	b.sizes = append(b.sizes, len(batch.Transactions))
	return fmt.Sprintf("session-%d", len(b.sizes)), b, nil
}

func (b *memBook) End(ctx context.Context, _ string, batch Batch, o Outcome) error {
	b.ended = append(b.ended, o)
	b.used.Today += len(batch.Transactions)
	b.used.MonthlyMicro += o.Usage.CostMicroUSD
	return ctx.Err()
}

func TestReadStopsAtItsLimits(t *testing.T) {
	now := func() time.Time { return time.Date(2026, 12, 28, 8, 0, 0, 0, time.UTC) }
	good := []headlesstest.Script{begin(), call(2, "save", `{"answers":[{"ref":"t1","title":"Fresh Market","kind":"purchase"}]}`), finish()}
	for name, c := range map[string]struct {
		book   *memBook
		most   int
		script []headlesstest.Script
		sizes  []int
		want   Result
	}{
		"nothing waits":      {book: &memBook{}, most: 100, script: good, want: Result{}},
		"all of it":          {book: &memBook{waiting: 5}, most: 100, script: good, sizes: []int{2, 2, 1}, want: Result{Asked: 5, Read: 3}},
		"never more":         {book: &memBook{waiting: 9}, most: 3, script: good, sizes: []int{2, 1}, want: Result{Asked: 3, Read: 2}},
		"the day's limit":    {book: &memBook{waiting: 9, used: Used{Today: 7}}, most: 100, script: good, sizes: []int{2, 1}, want: Result{Asked: 3, Read: 2, Stop: CodeLimitDaily}},
		"the month's limit":  {book: &memBook{waiting: 9, used: Used{MonthlyMicro: 9_999_000}}, most: 100, script: good, want: Result{Stop: CodeLimitMonthly}},
		"it ends":            {book: &memBook{waiting: 9}, most: 100, script: []headlesstest.Script{begin(), {headlesstest.Exit(3)}}, sizes: []int{2}, want: Result{Asked: 2, Stop: CodeProgramFailed}},
		"a rate limit waits": {book: &memBook{waiting: 9}, most: 100, script: []headlesstest.Script{begin(), {headlesstest.Emit(`{"type":"rate_limit_event","rate_limit_info":{"status":"rejected"},"uuid":"u","session_id":"s"}`), headlesstest.WaitEOF()}}, sizes: []int{2}, want: Result{Asked: 2, Stop: CodeRateLimited, Until: now().Add(pause)}},
	} {
		t.Run(name, func(t *testing.T) {
			_, o := play(t, c.script...)
			got, err := Read(t.Context(), c.book, o, Limits{Batch: 2, Daily: 10, MonthlyCostMicroUSD: 10_000_000}, c.most, now)
			if err != nil || got != c.want {
				t.Errorf("%+v, %v; want %+v", got, err, c.want)
			}
			if fmt.Sprint(c.book.sizes) != fmt.Sprint(c.sizes) {
				t.Errorf("batches %v, want %v", c.book.sizes, c.sizes)
			}
			if len(c.book.ended) != len(c.book.sizes) {
				t.Errorf("%d sessions began, %d ended", len(c.book.sizes), len(c.book.ended))
			}
		})
	}
}

// With one batch there is no second session that could meet the limit again.
func TestReadNamesWhatEndedItsOnlySession(t *testing.T) {
	for want, script := range map[Code]headlesstest.Script{
		CodeLimitTurns:    {headlesstest.Emit(headlesstest.ErrorResult("error_max_turns", "x")), headlesstest.WaitEOF()},
		CodeLimitCost:     {headlesstest.Emit(headlesstest.ErrorResult("error_max_budget_usd", "x")), headlesstest.WaitEOF()},
		CodeLimitTime:     {headlesstest.Hang()},
		CodeProgramFailed: {headlesstest.Exit(3)},
	} {
		t.Run(string(want), func(t *testing.T) {
			t.Parallel()
			_, o := play(t, begin(), script)
			if want == CodeLimitTime {
				o.Timeout = time.Second
			}
			b := &memBook{waiting: 2}
			got, err := Read(t.Context(), b, o, Limits{Batch: 2, Daily: 10, MonthlyCostMicroUSD: 10_000_000}, 2, time.Now)
			if err != nil || got != (Result{Asked: 2, Stop: want}) || len(b.ended) != 1 {
				t.Errorf("%+v, %v, %d ended", got, err, len(b.ended))
			}
		})
	}
}

func TestReadCountsAnUnknownCostAsTheMost(t *testing.T) {
	_, o := play(t, begin(), headlesstest.Script{headlesstest.Exit(3)})
	b := &memBook{waiting: 1, used: Used{MonthlyMicro: 900_000}}
	if _, err := Read(t.Context(), b, o, Limits{Batch: 2, Daily: 10, MonthlyCostMicroUSD: 1_000_000}, 5, time.Now); err != nil {
		t.Fatal(err)
	}
	if want := min(o.MaxCostMicroUSD, 100_000); len(b.ended) != 1 || b.ended[0].Usage.CostMicroUSD != want {
		t.Errorf("%+v, want a cost of %d", b.ended, want)
	}
}

func TestReadRecordsACancelledSession(t *testing.T) {
	_, o := play(t, begin(), headlesstest.Script{headlesstest.WaitEOF()})
	o.Grace = 50 * time.Millisecond
	ctx, cancel := context.WithCancel(t.Context())
	time.AfterFunc(300*time.Millisecond, cancel)
	b := &memBook{waiting: 9}
	got, err := Read(ctx, b, o, Limits{Batch: 2, Daily: 10, MonthlyCostMicroUSD: 10_000_000}, 100, time.Now)
	if err != nil || got.Stop != CodeCanceled || len(b.ended) != 1 {
		t.Errorf("%+v, %v, %d ended", got, err, len(b.ended))
	}
}

func TestReadRefusesToGoInCircles(t *testing.T) {
	_, o := play(t, begin(), finish())
	l := Limits{Batch: 1, Daily: 10, MonthlyCostMicroUSD: 10_000_000}
	b := &memBook{waiting: 9, again: true}
	if _, err := Read(t.Context(), b, o, l, 100, time.Now); err == nil || len(b.sizes) != 1 {
		t.Errorf("%v after %d sessions", err, len(b.sizes))
	}
	broken := errors.New("no database")
	if _, err := Read(t.Context(), &memBook{err: broken}, o, l, 100, time.Now); !errors.Is(err, broken) {
		t.Errorf("%v", err)
	}
	if _, err := Read(t.Context(), &memBook{}, o, Limits{}, 100, time.Now); err == nil {
		t.Error("a run without limits started")
	}
}

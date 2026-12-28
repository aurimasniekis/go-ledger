package assistant

import (
	"context"
	"errors"
	"time"
)

// The limits of a run, besides those of a session.
const (
	CodeLimitDaily   Code = "limit_daily"
	CodeLimitMonthly Code = "limit_monthly_cost"
)

const (
	// pause is how long a run waits after a rate limit without an end, or an
	// outage.
	pause = 15 * time.Minute
	// minSession is the least a session is started with, in millionths of a
	// dollar.
	minSession = 10_000
	// endTimeout bounds recording the end of a session after a cancel.
	endTimeout = 10 * time.Second
)

// Limits are what a run keeps to. Those of a session are in [Options].
type Limits struct {
	Batch               int
	Daily               int
	MonthlyCostMicroUSD int64
}

// Used is what the assistant used so far, by the reporting time zone.
type Used struct {
	Today        int
	MonthlyMicro int64
}

// Book is where a run takes its transactions from and what it writes down.
type Book interface {
	// Used counts today's transactions and this month's cost.
	Used(ctx context.Context) (Used, error)
	// Next returns up to n waiting transactions with what the assistant needs
	// for them, never one this run asked about already. A batch without
	// transactions ends the run.
	Next(ctx context.Context, n int) (Batch, error)
	// Begin records a session before it starts and returns its desk.
	Begin(ctx context.Context, s Start, b Batch) (id string, d Desk, err error)
	// End records how the session ended and what became of each transaction.
	End(ctx context.Context, id string, b Batch, o Outcome) error
}

// Result is how a run ended.
type Result struct {
	// Asked is how many transactions were given to the assistant, Read how
	// many it answered, Unsure how many of them it could not tell.
	Asked, Read, Unsure int
	// Stop says why the run ended early, CodeOK when nothing is left to read
	// or most was reached.
	Stop Code
	// Until is when it makes sense to go on after a rate limit or an outage.
	Until time.Time
}

// Blocked reports whether the assistant must wait for a person: the credential
// or the account needs attention, or the program is not what it should be.
func (c Code) Blocked() bool {
	switch c {
	case CodeCredentialRefused, CodeBilling, CodeUnexpectedTools, CodeProgramMissing:
		return true
	}
	return false
}

// Read gives waiting transactions to the assistant, batch after batch, until
// none is left, most were asked about, a limit is reached or the assistant
// cannot go on. The result is valid with an error too.
func Read(ctx context.Context, book Book, o Options, l Limits, most int, now func() time.Time) (Result, error) {
	var res Result
	if l.Batch < 1 || l.Batch > MaxBatch || l.Daily < 1 || l.MonthlyCostMicroUSD < 1 {
		return res, errors.New("assistant: a run needs its limits")
	}
	given := map[string]bool{}
	failures := 0
	for res.Asked < most {
		if ctx.Err() != nil {
			res.Stop = CodeCanceled
			return res, nil
		}
		used, err := book.Used(ctx)
		if err != nil {
			return res, err
		}
		left := l.MonthlyCostMicroUSD - used.MonthlyMicro
		switch {
		case used.Today >= l.Daily:
			res.Stop = CodeLimitDaily
			return res, nil
		case left < minSession:
			res.Stop = CodeLimitMonthly
			return res, nil
		}
		b, err := book.Next(ctx, min(l.Batch, most-res.Asked, l.Daily-used.Today))
		if err != nil {
			return res, err
		}
		if len(b.Transactions) == 0 {
			return res, nil
		}
		// A batch that comes back would cost money for ever.
		for _, t := range b.Transactions {
			if given[t.ID] {
				return res, errors.New("assistant: a transaction was given to the run twice")
			}
			given[t.ID] = true
		}
		out, err := readBatch(ctx, book, o, b, left)
		if err != nil {
			return res, err
		}
		res.Asked += len(b.Transactions)
		for _, sure := range out.Answered {
			res.Read++
			if !sure {
				res.Unsure++
			}
		}
		if out.Code == CodeOK {
			failures = 0
			continue
		}
		if failures++; out.Code.stops() || failures > 1 {
			res.Stop = out.Code
			if out.Code == CodeRateLimited || out.Code == CodeUnavailable {
				res.Until = now().Add(pause)
				if out.ResetsAt.After(now()) {
					res.Until = out.ResetsAt
				}
			}
			return res, nil
		}
	}
	return res, nil
}

// stops reports whether the next session would end the same way.
func (c Code) stops() bool {
	switch c {
	case CodeLimitTurns, CodeLimitTime, CodeLimitCost, CodeProgramFailed:
		return false
	}
	return true
}

func readBatch(ctx context.Context, book Book, o Options, b Batch, left int64) (Outcome, error) {
	o.MaxCostMicroUSD = min(o.MaxCostMicroUSD, left)
	id, desk, err := book.Begin(ctx, Start{Model: o.Model, Version: ProgramVersion, MaxCostMicroUSD: o.MaxCostMicroUSD}, b)
	if err != nil {
		return Outcome{}, err
	}
	out, err := Run(ctx, o, b, desk)
	if err != nil {
		out.Code = CodeProgramFailed
	}
	if !out.Usage.Reported && out.Version != "" {
		// What it cost is unknown, so it counts as the most it could cost.
		out.Usage.CostMicroUSD = o.MaxCostMicroUSD
	}
	endCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), endTimeout)
	defer cancel()
	return out, errors.Join(err, book.End(endCtx, id, b, out))
}

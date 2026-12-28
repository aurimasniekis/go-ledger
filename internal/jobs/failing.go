package jobs

import (
	"context"

	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
)

// Failing is a job, for one subject or as a whole, whose last runs all failed.
type Failing struct {
	Job     domjobs.Name
	Title   string
	Subject string
	// Times is how many runs failed in a row.
	Times int
	// Since is the identifier of the last run before the failures, empty when
	// none is kept.
	Since string
}

// failingLookback is how many of a job's runs are read to count failures.
const failingLookback = 500

// Failing lists the jobs that failed at least times in a row. A run still
// running, or stopped by a shutdown, neither counts nor ends the row.
func (r *Runner) Failing(ctx context.Context, times int) ([]Failing, error) {
	var out []Failing
	for _, def := range Definitions() {
		runs, err := r.store.List(ctx, Filter{Job: def.Name, Limit: failingLookback})
		if err != nil {
			return nil, err
		}
		type row struct {
			n     int
			since string
			over  bool
		}
		rows, order := map[string]*row{}, []string{}
		for _, rec := range runs {
			s := rows[rec.Subject]
			if s == nil {
				s = &row{}
				rows[rec.Subject] = s
				order = append(order, rec.Subject)
			}
			switch {
			case s.over || rec.State == StateRunning || rec.State == StateStopped:
			case rec.State == StateFailed || rec.State == StateInterrupted:
				s.n++
			default:
				s.over, s.since = true, rec.ID
			}
		}
		for _, subject := range order {
			if s := rows[subject]; s.n >= times && times > 0 {
				out = append(out, Failing{Job: def.Name, Title: def.Title, Subject: subject, Times: s.n, Since: s.since})
			}
		}
	}
	return out, nil
}

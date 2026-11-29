package httpapi

import (
	"context"
	"net/http"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/automatch"
)

// PaymentMatchingRunsPath starts an automatic payment-matching run (task X2,
// ADR-0039).
const PaymentMatchingRunsPath = APIPrefix + "/payment-matching/runs"

// latestRun is the body of GET /payment-matching/runs/latest: Ran is false
// before the first run since the server started (the state is unknown).
// Failed is true when the latest run ended with an error (At is then when it
// failed, and Run is null: its rule state is not known, not complete).
type latestRun struct {
	Ran    bool              `json:"ran"`
	Failed bool              `json:"failed"`
	At     *string           `json:"at"`
	Run    *automatch.Result `json:"run"`
}

// MatchingRunner runs the automatic payment matching for an actor.
// *automatch.Engine implements it.
type MatchingRunner interface {
	Request(ctx context.Context, actor audit.Actor) (automatch.Result, error)
	// Latest is the outcome of the latest finished run (X2d).
	Latest() automatch.LastRun
}

// PaymentMatchingLatestRunPath reads the outcome of the latest run.
const PaymentMatchingLatestRunPath = PaymentMatchingRunsPath + "/latest"

// registerMatching registers POST /payment-matching/runs. It runs the same
// engine as the run after every bank import; matches it writes are the
// system's (held to the automatic rules), and the run itself is audited as
// payment_matching.run for the caller. Like the matches it writes, it needs
// commitments:write.
func registerMatching(s *Server, run MatchingRunner) {
	// The latest run's state, so a screen can show that rule evaluation hit
	// its bound (X2d). It holds counts only, no bank text.
	s.HandleAPI("GET "+PaymentMatchingLatestRunPath, Requires(grantCommitmentsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		l := run.Latest()
		out := latestRun{Ran: l.Ran, Failed: l.Failed}
		if l.Ran {
			at := l.At.UTC().Format(time.RFC3339Nano)
			out.At = &at
			if !l.Failed {
				out.Run = &l.Result
			}
		}
		WriteJSON(w, http.StatusOK, out)
	}))
	s.HandleAPI("POST "+PaymentMatchingRunsPath, Requires(grantCommitmentsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// No options yet: the body is empty or an empty object.
		doc, err := decodeObject(r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		for k := range doc {
			WriteError(w, r, Validation(k, "unknown field "+k))
			return
		}
		res, err := run.Request(r.Context(), actor(r))
		if err != nil {
			WriteError(w, r, err)
			return
		}
		WriteJSON(w, http.StatusOK, res)
	}))
}

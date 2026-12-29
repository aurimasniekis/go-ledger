package main

import (
	"context"
	"errors"
	"log/slog"
	"path/filepath"

	"github.com/aurimasniekis/go-ledger/internal/assistant"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	jobstate "github.com/aurimasniekis/go-ledger/internal/jobs"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/sorter"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
	sortingstore "github.com/aurimasniekis/go-ledger/internal/store/sorting"
)

// programDir is where the assistant's program is kept, beside the database.
const programDir = "claude"

// assistantReason is stored with a payment match that the assistant suggests.
const assistantReason = "the assistant read the payment as this commitment"

// wireAssistant builds what sorts transactions: the rules and the assistant
// (ADR-0122, ADR-0123). Nothing runs before the first Sort. Its work ends with
// base; stop ends the subscription to the settings and the program's files.
func wireAssistant(base context.Context, runner jobs.Runner, st *sortingstore.Store, svc *settings.Service, databasePath string, suggested matches.Store, facts *bankfacts.Store, propose func(context.Context, assistant.Proposal) error, log *slog.Logger) (s *sorter.Service, stop func()) {
	program := assistant.NewProgram(assistant.ProgramOptions{Dir: filepath.Join(filepath.Dir(databasePath), programDir), Log: log})
	s = sorter.New(base, sorter.Options{
		Store: st, Program: program, Jobs: assistantRuns{Runner: runner, runs: st}, Log: log,
		Settings: func() sorter.Settings { return sorterSettings(svc.Snapshot()) },
		Propose:  propose,
		Suggest: func(ctx context.Context, transactionID, occurrenceID string) error {
			t, err := facts.Transaction(ctx, banking.TransactionID(transactionID))
			if err != nil {
				return err
			}
			reason := assistantReason
			_, err = suggested.Create(ctx, audit.System, matches.New{TransactionID: t.ID, OccurrenceID: occurrenceID, Amount: t.Amount.Abs(),
				Origin: matches.OriginModel, State: matches.StateSuggested, Reason: &reason})
			return err
		},
	})
	if err := s.Recover(base); err != nil {
		log.Warn("sorting runs that a restart cut short were not closed", "error", err.Error())
	}
	cancel := svc.Subscribe(func(ctx context.Context, _ *settings.Snapshot) error {
		s.SettingsChanged(ctx)
		return nil
	}, "assistant")
	return s, func() {
		cancel()
		program.Close()
	}
}

// assistantRuns makes a run of the assistant that stopped early show in the
// job's history as that, with the reason as its code. The sorter itself ends
// such a run without an error.
type assistantRuns struct {
	jobs.Runner
	runs assistantRunReader
}

// Run implements [jobs.Runner].
func (r assistantRuns) Run(ctx context.Context, job jobs.Name, subject string, t jobs.Trigger, by audit.Actor, do func(context.Context, *jobs.Run) error) error {
	if job != jobs.Assistant {
		return r.Runner.Run(ctx, job, subject, t, by, do)
	}
	var stopped error
	err := r.Runner.Run(ctx, job, subject, t, by, func(ctx context.Context, run *jobs.Run) error {
		if err := do(ctx, run); err != nil {
			return err
		}
		// Ending the run cancels its context.
		last, err := r.runs.Runs(context.WithoutCancel(ctx), sorting.RunAssistant, "", 1)
		if err != nil || len(last) == 0 || run.WasIdle() {
			return nil
		}
		switch l := last[0]; {
		case l.State == sorting.RunStopped && refusedOrLimit(l.Reason) && run.Counts()["read"] == 0:
			stopped = jobstate.Fail(l.Reason, nil)
		case l.State == sorting.RunStopped:
			stopped = jobstate.Partial(l.Reason, nil)
		}
		return stopped
	})
	if stopped != nil && errors.Is(err, stopped) {
		return nil
	}
	return err
}

func sorterSettings(snap *settings.Snapshot) sorter.Settings {
	cfg := snap.Config()
	return sorter.Settings{Assistant: cfg.Assistant, Learning: cfg.Learning.Mode,
		KeyUnreadable: cfg.Assistant.Credential == string(assistant.CredentialAPIKey) && snap.SecretInfo("assistant.api_key").Unreadable}
}

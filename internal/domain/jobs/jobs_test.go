package jobs

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
)

func TestDirect(t *testing.T) {
	ctx := context.Background()
	var out bytes.Buffer
	d := NewDirect(slog.New(slog.NewTextHandler(&out, nil)))
	run := func(subject string, do func(context.Context, *Run) error) error {
		return d.Run(ctx, BankRefresh, subject, TriggerSchedule, audit.System, do)
	}
	err := run("a", func(ctx context.Context, r *Run) error {
		r.Log().InfoContext(ctx, "refreshed")
		r.Count("new", 2)
		r.Count("new", 1)
		if n := r.Counts()["new"]; n != 3 {
			t.Errorf("count %d, want 3", n)
		}
		if err := run("a", nil); !errors.Is(err, ErrRunning) {
			t.Errorf("the same subject again: %v, want ErrRunning", err)
		}
		return run("b", func(_ context.Context, r *Run) error {
			if r.WasIdle() {
				t.Error("idle before Idle")
			}
			r.Idle()
			if !r.WasIdle() {
				t.Error("not idle after Idle")
			}
			return nil
		})
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "refreshed") {
		t.Errorf("the log has no line of the run: %q", out.String())
	}
	want := errors.New("no")
	if err := run("a", func(context.Context, *Run) error { return want }); !errors.Is(err, want) {
		t.Errorf("a failed run: %v", err)
	}
	if err := run("a", func(context.Context, *Run) error { return nil }); err != nil {
		t.Errorf("a run after a failed one: %v", err)
	}
}

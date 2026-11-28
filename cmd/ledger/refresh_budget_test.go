package main

import (
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
)

// B6f: the wait for a refresh and the start grace added after it stay inside
// refreshTimeout, so a small http.write_timeout keeps its margin for the answer.
func TestRefreshBudgetKeepsTheGraceInsideTheMargin(t *testing.T) {
	if to, gr := refreshBudget(0); to != 0 || gr != 0 {
		t.Errorf("unbounded write timeout: got %v, %v; want 0, 0", to, gr)
	}
	for _, write := range []time.Duration{time.Second, 3 * time.Second, 6 * time.Second, 7 * time.Second, 10 * time.Second, 30 * time.Second, time.Minute} {
		to, gr := refreshBudget(write)
		if to <= 0 || gr <= 0 {
			t.Errorf("write %v: timeout %v grace %v, want both positive", write, to, gr)
		}
		if to+gr > refreshTimeout(write) {
			t.Errorf("write %v: timeout %v + grace %v exceeds refreshTimeout %v", write, to, gr, refreshTimeout(write))
		}
		if gr > bankconnect.DefaultRefreshStartGrace {
			t.Errorf("write %v: grace %v above the default", write, gr)
		}
	}
	if _, gr := refreshBudget(time.Minute); gr != bankconnect.DefaultRefreshStartGrace {
		t.Errorf("a large write timeout keeps the default grace, got %v", gr)
	}
}

// A write timeout of a second or less leaves half of it for the refresh, so the
// wait, the start grace and the answer all fit inside the write deadline.
func TestRefreshBudgetFitsSmallWriteTimeouts(t *testing.T) {
	for _, write := range []time.Duration{2 * time.Millisecond, 500 * time.Millisecond, time.Second} {
		total := refreshTimeout(write)
		if total <= 0 || total > write/2 {
			t.Errorf("write %v: refreshTimeout %v, want in (0, %v]", write, total, write/2)
		}
		to, gr := refreshBudget(write)
		if to <= 0 || gr <= 0 || to+gr > total || to+gr > write {
			t.Errorf("write %v: timeout %v grace %v do not fit (refreshTimeout %v)", write, to, gr, total)
		}
	}
}

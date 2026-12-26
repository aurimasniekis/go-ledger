package bankconnect

import (
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/bankimport"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
)

// no_provider means "only the application is off" whatever the scheduler said
// last, which can be older than the change that the answer is read after.
func TestScheduleForOutdatedNoProvider(t *testing.T) {
	last := &bankimport.ConnectionStatus{Schedule: bankimport.ScheduleNoProvider}
	// Disconnected by the person after the pass that found the application off.
	if got := scheduleFor(banking.Connection{Status: banking.ConnectionDisconnected}, last, false); got == nil || got.Schedule != bankimport.ScheduleNotActive {
		t.Errorf("disconnected: %+v", got)
	}
	// Turned on again since that pass.
	if got := scheduleFor(banking.Connection{Status: banking.ConnectionActive}, last, false); got != nil {
		t.Errorf("turned on again: %+v", got)
	}
}

package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
)

// "Today" resolves in the zone pinned in the request, not in the live zone
// (ADR-0066 point 6a): the zone function changes between calls, and one request
// still sees one zone throughout.
func TestTodayUsesTheRequestPinnedZone(t *testing.T) {
	east := calendar.MustLoadZone("Pacific/Kiritimati") // UTC+14
	west := calendar.MustLoadZone("Pacific/Pago_Pago")  // UTC-11
	now := func() time.Time { return time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC) }

	calls := 0
	zone := calendar.ZoneFunc(func() calendar.Zone { // a different zone on every call
		calls++
		if calls%2 == 1 {
			return east
		}
		return west
	})
	todayFn := newToday(zone, now)

	var first, second calendar.Date
	h := pinZone(zone)(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		var err error
		if first, err = todayFn(r.Context()); err != nil {
			t.Error(err)
		}
		if second, err = todayFn(r.Context()); err != nil {
			t.Error(err)
		}
	}))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
	if first != second {
		t.Fatalf("one request saw two zones: %s then %s", first, second)
	}
	if want, _ := east.Today(now()); first != want {
		t.Errorf("today %s, want %s (the zone in force when the request started)", first, want)
	}

	// Without a pin the live zone answers, and it differs between calls.
	a, _ := todayFn(context.Background())
	b, _ := todayFn(context.Background())
	if a == b {
		t.Errorf("unpinned calls agreed (%s): the test zone function does not change", a)
	}
}

package resource

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestNewIDIsValidAndOrderedByTime(t *testing.T) {
	a := NewIDAt(time.UnixMilli(1_700_000_000_000))
	b := NewIDAt(time.UnixMilli(1_700_000_001_000))
	if !ValidID(a) || !ValidID(b) {
		t.Fatalf("generated IDs are not valid: %q %q", a, b)
	}
	if a >= b {
		t.Fatalf("IDs do not sort by time: %q >= %q", a, b)
	}
	if first, second := NewID(), NewID(); first == second {
		t.Fatal("two new IDs are equal")
	}
	// The time part is fixed by the millisecond.
	if a[:10] != NewIDAt(time.UnixMilli(1_700_000_000_000))[:10] {
		t.Fatal("time part differs for the same millisecond")
	}
}

func TestValidIDRefusesNonCanonicalSpellings(t *testing.T) {
	good := NewID()
	for _, s := range []string{
		"",
		good[:25],
		good + "0",
		strings.ToLower(good),
		"8" + good[1:], // over 128 bits
		good[:25] + "I",
		good[:25] + "L",
		good[:25] + "O",
		good[:25] + "U",
		good[:25] + "-",
	} {
		if ValidID(s) {
			t.Errorf("ValidID(%q) = true", s)
		}
	}
	if !ValidID("7ZZZZZZZZZZZZZZZZZZZZZZZZZ") || !ValidID("00000000000000000000000000") {
		t.Error("boundary IDs refused")
	}
}

func TestVersionConflictError(t *testing.T) {
	err := fmt.Errorf("update: %w", &VersionConflictError{Expected: 2, Current: 3})
	var vc *VersionConflictError
	if !errors.As(err, &vc) || vc.Current != 3 || vc.Expected != 2 {
		t.Fatalf("errors.As failed: %v", err)
	}
	if !strings.Contains(err.Error(), "expected version 2") {
		t.Fatalf("message: %v", err)
	}
}

// Concurrent callers get unique IDs, increasing within each goroutine.
func TestNewIDConcurrentCallersAreUniqueAndIncreasing(t *testing.T) {
	const workers, each = 8, 5000
	got := make([][]string, workers)
	var wg sync.WaitGroup
	for w := range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ids := make([]string, each)
			for i := range ids {
				ids[i] = NewID()
			}
			got[w] = ids
		}()
	}
	wg.Wait()
	seen := make(map[string]bool, workers*each)
	for w, ids := range got {
		for i, id := range ids {
			if seen[id] {
				t.Fatalf("duplicate ID %s", id)
			}
			seen[id] = true
			if i > 0 && id <= ids[i-1] {
				t.Fatalf("worker %d: %s after %s", w, id, ids[i-1])
			}
		}
	}
}

// When the 80 bits are used up within one millisecond, the next ID moves to
// the following millisecond with fresh entropy.
func TestNewIDOverflowMovesToTheNextMillisecond(t *testing.T) {
	g := &generator{fill: func(b []byte) { copy(b, []byte{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}) }}
	g.started, g.ms = true, 1000
	g.entropy = [10]byte{0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff}
	id := g.next(1000)
	if g.ms != 1001 || g.entropy != [10]byte{1, 2, 3, 4, 5, 6, 7, 8, 9, 10} {
		t.Fatalf("ms %d entropy %v", g.ms, g.entropy)
	}
	if want := encode(1001, g.entropy); id != want || !ValidID(id) {
		t.Fatalf("%s, want %s", id, want)
	}
	if next := g.next(1000); next <= id {
		t.Fatalf("%s after %s", next, id)
	}
}

// A clock that steps back does not make IDs go back.
func TestNewIDKeepsIncreasingWhenTheClockStepsBack(t *testing.T) {
	g := &generator{fill: func(b []byte) { b[9] = 7 }}
	prev := g.next(5000)
	for _, ms := range []int64{4000, 4999, 5000, 3, 5001, 5001} {
		id := g.next(ms)
		if id <= prev || !ValidID(id) {
			t.Fatalf("%s after %s at clock %d", id, prev, ms)
		}
		prev = id
	}
}

func TestNewIDMonotonic(t *testing.T) {
	prev := NewID()
	for i := 0; i < 20000; i++ {
		id := NewID()
		if !ValidID(id) || id <= prev {
			t.Fatalf("%s after %s", id, prev)
		}
		prev = id
	}
}

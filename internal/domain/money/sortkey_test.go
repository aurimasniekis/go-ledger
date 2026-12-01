package money

import (
	"math/rand/v2"
	"slices"
	"testing"
)

// SortKey orders exactly like Cmp, and equal values of different scales share
// a key.
func TestSortKeyOrdersLikeCmp(t *testing.T) {
	vals := []string{"-1000", "-999.99", "-12.5", "-12.50", "-12.05", "-12", "-3.1", "-3", "-0.55", "-0.5", "-0.05", "-0.001",
		"0", "0.00", "0.001", "0.05", "0.5", "0.55", "3", "3.1", "12", "12.05", "12.5", "12.500", "999.99", "1000", "123456789012345678901234567890.5"}
	for _, a := range vals {
		for _, b := range vals {
			da, db := MustParseDecimal(a), MustParseDecimal(b)
			ka, kb := da.SortKey(), db.SortKey()
			want := da.Cmp(db)
			got := 0
			if ka < kb {
				got = -1
			} else if ka > kb {
				got = 1
			}
			if got != want {
				t.Errorf("%s vs %s: key order %d, Cmp %d (keys %q %q)", a, b, got, want, ka, kb)
			}
		}
	}
}

func TestSortKeyRandomMatchesCmp(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2))
	ds := make([]Decimal, 400)
	for i := range ds {
		ds[i] = NewDecimal(r.Int64N(2_000_001)-1_000_000, int32(r.IntN(4)))
	}
	byKey := slices.Clone(ds)
	slices.SortStableFunc(byKey, func(a, b Decimal) int {
		ka, kb := a.SortKey(), b.SortKey()
		switch {
		case ka < kb:
			return -1
		case ka > kb:
			return 1
		}
		return 0
	})
	for i := 1; i < len(byKey); i++ {
		if byKey[i-1].Cmp(byKey[i]) > 0 {
			t.Fatalf("key order puts %s before %s", byKey[i-1], byKey[i])
		}
	}
}

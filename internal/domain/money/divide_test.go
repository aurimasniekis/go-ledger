package money

import "testing"

func TestDivRound(t *testing.T) {
	for _, c := range []struct {
		in    string
		n     int64
		scale int32
		want  string
	}{
		{"100", 3, 2, "33.33"},
		{"200", 3, 2, "66.67"},
		{"0.05", 2, 2, "0.02"}, // tie to even
		{"0.15", 2, 2, "0.08"},
		{"-0.15", 2, 2, "-0.08"},
		{"-100", 3, 2, "-33.33"},
		{"1.23456", 1, 2, "1.23"},
		{"17071.18", 12, 2, "1422.60"},
		{"5", 10, 0, "0"},
	} {
		if got := MustParseDecimal(c.in).DivRound(c.n, c.scale).String(); got != c.want {
			t.Errorf("%s / %d at %d = %s, want %s", c.in, c.n, c.scale, got, c.want)
		}
	}
}

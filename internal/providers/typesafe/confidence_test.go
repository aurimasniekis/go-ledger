package typesafe

import "testing"

// TestConfidenceTruncates: a probability is rendered by truncation to six
// decimals, never rounded up, so rendering cannot lift it onto the auto-apply
// floor (decision C-AA).
func TestConfidenceTruncates(t *testing.T) {
	for in, want := range map[float64]string{
		0.8999996: "0.899999",
		0.9:       "0.9",
		0.9000004: "0.9",
		0.9001:    "0.9001",
		1:         "1",
		0:         "0",
		1.5:       "1",
		-0.2:      "0",
		0.45:      "0.45",
	} {
		if got := confidence(in); got != want {
			t.Errorf("confidence(%v) = %q, want %q", in, got, want)
		}
	}
}

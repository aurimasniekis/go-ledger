package merchants

import "testing"

func TestDomain(t *testing.T) {
	for in, want := range map[string]string{
		"shop.example":                    "shop.example",
		" https://www.Shop.example/a?b#c": "shop.example",
		"http://sub.shop.example.":        "sub.shop.example",
		"www.example":                     "www.example",
		"xn--bcher-kva.example":           "xn--bcher-kva.example",
	} {
		if got := NormalizeDomain(in); got != want || len(CheckDomain(got)) > 0 {
			t.Errorf("%q gives %q (%v), want %q", in, got, CheckDomain(got), want)
		}
	}
	for _, bad := range []string{"", "shop", "10.0.0.1", "[::1]", "shop.example:8080", "user@shop.example", "-a.example", "a..example", "shop .example", "bücher.example", "localhost", "a.b1"} {
		if len(CheckDomain(NormalizeDomain(bad))) == 0 {
			t.Errorf("%q was accepted", bad)
		}
	}
}

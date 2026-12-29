package assistant

import (
	"strings"
	"testing"
)

// turnText turns the direction of the text around it and is not visible.
var turnText = string(rune(0x202e))

func TestCleanText(t *testing.T) {
	arabic := ""
	for r := rune(0x661); r <= 0x666; r++ {
		arabic += string(r)
	}
	for in, want := range map[string]string{
		"CARD-000111 Card transaction of 12.34 EUR issued by Fresh Market Vilnius": "CARD-[number] Card transaction of 12.34 EUR issued by Fresh Market Vilnius",
		"Transfer LT12 1000 0111 0100 1000 Fresh Market":                           "Transfer [account] Fresh Market",
		"to lt121000011101001000, thanks":                                          "to [account], thanks",
		"GB29 NWBK 6016 1331 9268 19 rent":                                         "[account] rent",
		"card 4111 1111 1111 1111 paid":                                            "card [number] paid",
		"card 4111-1111-1111-1111 paid":                                            "card [number] paid",
		"ref 12345 and 123456":                                                     "ref 12345 and [number]",
		"arabic " + arabic + " x":                                                  "arabic [number] x",
		"AB12 SHOP CITY PARK":                                                      "AB12 SHOP CITY PARK",
		"on 2026-12-28 at 10:15":                                                   "on 2026-12-28 at 10:15",
		"a" + turnText + "b\x00c\n\n d":                                            "a b c d",
		"":                                                                         "",
	} {
		if got := CleanText(in); got != want {
			t.Errorf("CleanText(%q) = %q, want %q", in, got, want)
		}
	}
	if n := len(CleanText(strings.Repeat("ab ", 1000))); n > maxText {
		t.Errorf("length %d", n)
	}
}

func TestCheckTitle(t *testing.T) {
	for in, ok := range map[string]bool{
		"Fresh Market": true, "Booking.com": true, "7-Eleven": true, "  Fresh   Market ": true, "Café 1933": true,
		"": false, " ": false, "Fresh Market 123456": false, "https://example.com/x": false, "example.com/pay": false,
		"mail me@example.com": false, "[number]": false, "a" + turnText + "b": false, "a\nb": false, strings.Repeat("a", maxTitle+1): false,
	} {
		if _, why := checkTitle(in, maxTitle); (why == "") != ok {
			t.Errorf("checkTitle(%q): %q", in, why)
		}
	}
	if got, _ := checkTitle("  Fresh   Market ", maxTitle); got != "Fresh Market" {
		t.Errorf("got %q", got)
	}
}

func TestCheckLabel(t *testing.T) {
	for in, ok := range map[string]bool{
		"Subscription": true, "Work travel": true,
		"www.example.com": false, "<b>": false, "a/b": false, "1234567": false, strings.Repeat("a", maxLabel+1): false,
	} {
		if _, why := checkLabel(in); (why == "") != ok {
			t.Errorf("checkLabel(%q): %q", in, why)
		}
	}
}

func TestCheckWebsite(t *testing.T) {
	for in, want := range map[string]string{
		"example.com": "example.com", "Shop.Example.COM ": "shop.example.com", "xn--caf-dma.example": "xn--caf-dma.example",
		"https://example.com": "", "example.com/a": "", "example.com:8080": "", "user@example.com": "", "10.0.0.1": "", "::1": "",
		"localhost": "", "nas.local": "", "a..com": "", "-a.com": "", "example.com.": "", "café.com": "", "1.2": "", "": "",
	} {
		if got, why := checkWebsite(in); got != want || (why == "") != (want != "") {
			t.Errorf("checkWebsite(%q) = %q, %q", in, got, why)
		}
	}
}

func TestRefs(t *testing.T) {
	r := newRefs("t")
	if r.ref("A") != "t1" || r.ref("B") != "t2" || r.ref("A") != "t1" || r.known("C") != "" {
		t.Fatal("names")
	}
	if id, ok := r.id("t2"); !ok || id != "B" {
		t.Fatal("id")
	}
	for _, bad := range []string{"", "t", "t0", "t3", "t01", "t+1", "t-1", "x1", "A", "1"} {
		if _, ok := r.id(bad); ok {
			t.Errorf("%q names something", bad)
		}
	}
}

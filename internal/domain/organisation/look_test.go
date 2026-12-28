package organisation

import (
	"strings"
	"testing"
)

func TestLeastUsed(t *testing.T) {
	if c := LeastUsed(nil); c != ColorRed {
		t.Errorf("first color %s, want red", c)
	}
	if c := LeastUsed(map[Color]int{ColorRed: 1, ColorOrange: 1}); c != ColorAmber {
		t.Errorf("third color %s, want amber", c)
	}
	used := map[Color]int{}
	for range Colors() {
		used[LeastUsed(used)]++
	}
	if len(used) != len(Colors()) {
		t.Errorf("twelve definitions got %d colors, want each once: %v", len(used), used)
	}
}

func TestLookValidation(t *testing.T) {
	icon := func(s string) *string { return &s }
	for _, tc := range []struct {
		kind Kind
		f    Fields
		ok   bool
	}{
		{KindCategory, Fields{Name: "x", Color: ColorGreen, Icon: icon("mdi:basket")}, true},
		{KindLabel, Fields{Name: "x", Icon: icon("simple-icons:github")}, true},
		{KindLabel, Fields{Name: "x", Color: "#ff0000"}, false},
		{KindLabel, Fields{Name: "x", Icon: icon("mdi")}, false},
		{KindLabel, Fields{Name: "x", Icon: icon("mdi:a:b")}, false},
		{KindLabel, Fields{Name: "x", Icon: icon("mdi:<svg>")}, false},
		{KindLabel, Fields{Name: "x", Icon: icon("mdi:" + strings.Repeat("a", MaxIcon))}, false},
		{KindBucket, Fields{Name: "x", Color: ColorGreen}, false},
		{KindBucket, Fields{Name: "x", Icon: icon("mdi:basket")}, false},
	} {
		if errs := tc.f.Validate(tc.kind); (len(errs) == 0) != tc.ok {
			t.Errorf("%s %+v: %v, want ok %v", tc.kind, tc.f, errs, tc.ok)
		}
	}
}

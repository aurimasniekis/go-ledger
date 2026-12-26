package httpapi

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// The recovery page is served without the UI, so its colours are copies: they
// must stay those of the UI's light and dark themes.
func TestRecoveryPageColours(t *testing.T) {
	css, err := os.ReadFile("../../web/src/index.css")
	if err != nil {
		t.Fatal(err)
	}
	var page strings.Builder
	if err := recoveryPage.Execute(&page, struct{ Token, Action string }{"<t>", "/a"}); err != nil {
		t.Fatal(err)
	}
	if s := page.String(); strings.Contains(s, "<script") || strings.Contains(s, "<t>") {
		t.Fatalf("the page has a script or an unescaped token: %s", s)
	}
	decl := regexp.MustCompile(`--([a-z-]+): ?(#[0-9a-f]{6})`)
	// The first two values of a token in index.css are its light and its dark one.
	want := map[string][]string{}
	for _, m := range decl.FindAllStringSubmatch(string(css), -1) {
		want[m[1]] = append(want[m[1]], m[2])
	}
	got := map[string][]string{}
	for _, m := range decl.FindAllStringSubmatch(page.String(), -1) {
		got[m[1]] = append(got[m[1]], m[2])
	}
	if len(got) != 8 {
		t.Fatalf("%d colours on the page, want 8", len(got))
	}
	for name, vals := range got {
		if len(vals) != 2 || len(want[name]) < 2 || vals[0] != want[name][0] || vals[1] != want[name][1] {
			t.Errorf("--%s is %v on the page, %v in index.css", name, vals, want[name])
		}
	}
}

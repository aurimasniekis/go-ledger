package web

import (
	"strings"
	"testing"
)

// TestIconHostOnlyWhileIconsAreOn: the policy names one other host, for
// connections only, and only while the icons are on; scripts stay the bundle's.
func TestIconHostOnlyWhileIconsAreOn(t *testing.T) {
	on := true
	h := Handler(testAssets, WithIcons(func() bool { return on }))
	policy := func() string { return get(h, "GET", "/transactions").Header().Get("Content-Security-Policy") }
	if p := policy(); !strings.Contains(p, "; connect-src 'self' https://api.iconify.design; ") || strings.Count(p, "https:") != 1 || !strings.Contains(p, "; script-src 'self'; ") {
		t.Errorf("icons on: %s", p)
	}
	on = false
	off := policy()
	if !strings.Contains(off, "; connect-src 'self'; ") || strings.Contains(off, "https:") {
		t.Errorf("icons off: %s", off)
	}
	if p := get(Handler(testAssets), "GET", "/").Header().Get("Content-Security-Policy"); p != off {
		t.Errorf("without the option: %s", p)
	}
}

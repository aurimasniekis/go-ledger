package web

import (
	"encoding/json"
	"os"
	"regexp"
	"strings"
	"testing"
)

// web/public is copied as is to the root of the build, so these tests read the sources and need no build.
const (
	indexPath = "../../web/index.html"
	publicDir = "../../web/public"
)

// linkedFiles lists what index.html and the manifest name, the entry module (bundled by the build) excepted.
func linkedFiles(t *testing.T) []string {
	t.Helper()
	index, err := os.ReadFile(indexPath)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, m := range regexp.MustCompile(`(?:href|src)="(/[^"]+)"`).FindAllStringSubmatch(string(index), -1) {
		if !strings.HasPrefix(m[1], "/src/") {
			names = append(names, m[1])
		}
	}
	data, err := os.ReadFile(publicDir + "/manifest.webmanifest")
	if err != nil {
		t.Fatal(err)
	}
	var manifest struct {
		Icons []struct {
			Src string `json:"src"`
		} `json:"icons"`
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	for _, i := range manifest.Icons {
		names = append(names, i.Src)
	}
	return names
}

func TestIconsAndManifestAreServedWithTheirTypes(t *testing.T) {
	// The handler takes no session: what it serves is served before sign-in.
	h := Handler(os.DirFS(publicDir))
	types := map[string]string{
		"/favicon.ico":           "image/x-icon",
		"/favicon.svg":           "image/svg+xml",
		"/apple-touch-icon.png":  "image/png",
		"/icon-192.png":          "image/png",
		"/icon-512.png":          "image/png",
		"/icon-maskable-512.png": "image/png",
		"/manifest.webmanifest":  "application/manifest+json",
		"/theme-init.js":         "text/javascript; charset=utf-8",
	}
	names := linkedFiles(t)
	if len(names) != 8 {
		t.Fatalf("index.html and the manifest name %d files: %v", len(names), names)
	}
	for _, name := range names {
		want, ok := types[name]
		if !ok {
			t.Fatalf("%s: unexpected file", name)
		}
		rec := get(h, "GET", name)
		if rec.Code != 200 {
			t.Fatalf("%s: named, but got %d", name, rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); ct != want {
			t.Errorf("%s: Content-Type %q, want %q", name, ct, want)
		}
		// No hash in the name: always revalidated.
		if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" || rec.Header().Get("ETag") == "" {
			t.Errorf("%s: Cache-Control %q, ETag %q", name, cc, rec.Header().Get("ETag"))
		}
	}
}

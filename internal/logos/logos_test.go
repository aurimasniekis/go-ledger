package logos

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

const testKey = "sk_test_not_a_real_key"

func picture(w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 200, A: 255})
	var b bytes.Buffer
	_ = png.Encode(&b, img)
	return b.Bytes()
}

// server is logo.dev and its picture host in one.
type server struct {
	*httptest.Server
	status  int
	url     string // overrides the picture's address
	etag    string
	image   []byte
	imgType string
	img     int // the picture's status
	asked   []string
}

func newServer(t *testing.T) (*server, *Client) {
	t.Helper()
	s := &server{status: 200, etag: "v1", image: picture(64, 64), imgType: "image/png", img: 200}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v2/brands/logo", func(w http.ResponseWriter, r *http.Request) {
		s.asked = append(s.asked, r.URL.Query().Get("domain"))
		if r.Header.Get("Authorization") != "Bearer "+testKey {
			t.Error("the key was not sent")
		}
		if len(r.URL.Query()) != 1 {
			t.Errorf("sent %s", r.URL.RawQuery)
		}
		w.WriteHeader(s.status)
		u := s.url
		if u == "" {
			u = s.URL + "/picture?signature=abc"
		}
		_, _ = fmt.Fprintf(w, `{"data":{"object":"image","status":"ready","url":%q,"etag":%q}}`, u, s.etag)
	})
	mux.HandleFunc("GET /picture", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			t.Error("the key was sent to the picture's host")
		}
		if q := r.URL.Query(); q.Get("signature") != "abc" || q.Get("format") != "png" {
			t.Errorf("picture asked with %s", r.URL.RawQuery)
		}
		if s.img == http.StatusFound {
			w.Header().Set("Location", "https://elsewhere.example/x.png")
		}
		w.Header().Set("Content-Type", s.imgType)
		w.WriteHeader(s.img)
		_, _ = w.Write(s.image)
	})
	s.Server = httptest.NewServer(mux)
	t.Cleanup(s.Close)
	c := NewClient(testKey)
	c.base = s.URL
	c.allows = func(u *url.URL) bool { return u.Host == strings.TrimPrefix(s.URL, "http://") }
	return s, c
}

func TestFetch(t *testing.T) {
	for _, tc := range []struct {
		name string
		set  func(*server)
		etag string
		want error
	}{
		{"a logo", func(*server) {}, "", nil},
		{"a newer logo", func(*server) {}, "v0", nil},
		{"the same logo", func(*server) {}, "v1", ErrUnchanged},
		{"none", func(s *server) { s.status = 404 }, "", ErrNone},
		{"being prepared", func(s *server) { s.status = 202 }, "", ErrLater},
		{"too many requests", func(s *server) { s.status = 429 }, "", ErrLater},
		{"out of credits", func(s *server) { s.status = 402 }, "", ErrOutOfCredits},
		{"key refused", func(s *server) { s.status = 401 }, "", ErrKeyRefused},
		{"account suspended", func(s *server) { s.status = 403 }, "", ErrKeyRefused},
		{"foreign host", func(s *server) { s.url = "https://elsewhere.example/x.png" }, "", ErrUnusable},
		{"wrong type", func(s *server) { s.imgType = "image/svg+xml"; s.image = []byte("<svg/>") }, "", ErrUnusable},
		{"text called a picture", func(s *server) { s.image = []byte("<html>") }, "", ErrUnusable},
		{"too many bytes", func(s *server) { s.image = make([]byte, maxDownload+1) }, "", ErrUnusable},
		{"too many pixels", func(s *server) { s.image = picture(maxSide+1, 1) }, "", ErrUnusable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, c := newServer(t)
			tc.set(s)
			p, err := c.Fetch(context.Background(), "shop.example", tc.etag)
			if !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
			if tc.want == nil {
				if _, err := png.Decode(bytes.NewReader(p.PNG)); err != nil || p.ETag != "v1" {
					t.Errorf("picture %v, etag %q", err, p.ETag)
				}
			}
			if err != nil && (strings.Contains(err.Error(), testKey) || strings.Contains(err.Error(), "http://")) {
				t.Errorf("the error gives away the key or an address: %v", err)
			}
		})
	}
	t.Run("a redirect is not followed", func(t *testing.T) {
		s, c := newServer(t)
		s.img = http.StatusFound
		if _, err := c.Fetch(context.Background(), "shop.example", ""); err == nil {
			t.Error("accepted")
		}
	})
	t.Run("unreachable", func(t *testing.T) {
		s, c := newServer(t)
		s.Close()
		if _, err := c.Fetch(context.Background(), "shop.example", ""); err == nil || strings.Contains(err.Error(), "127.0.0.1") {
			t.Errorf("got %v", err)
		}
	})
}

func TestUnderLogoDev(t *testing.T) {
	for addr, want := range map[string]bool{
		"https://img.logo.dev/a": true, "https://logo.dev/a": true, "https://IMG.logo.dev:443/a": true,
		"http://img.logo.dev/a": false, "https://img.logo.dev:8443/a": false, "https://logo.dev.example/a": false,
		"https://notlogo.dev/a": false, "https://u@img.logo.dev/a": false, "https://127.0.0.1/a": false,
	} {
		u, err := url.Parse(addr)
		if err != nil {
			t.Fatal(err)
		}
		if underLogoDev(u) != want {
			t.Errorf("%s: %v", addr, !want)
		}
	}
}

// memory is a Store in memory.
type memory struct {
	want  []Wanted
	logos map[string]Logo
}

func (m *memory) Logo(_ context.Context, id string) (Logo, error) {
	if l, ok := m.logos[id]; ok {
		return l, nil
	}
	return Logo{}, resource.ErrNotFound
}
func (m *memory) Due(context.Context, time.Time, time.Time, int) ([]Wanted, error) {
	var out []Wanted
	for _, w := range m.want {
		if _, ok := m.logos[w.MerchantID]; !ok {
			out = append(out, w)
		}
	}
	return out, nil
}
func (m *memory) Want(_ context.Context, id string) (Wanted, error) {
	for _, w := range m.want {
		if w.MerchantID == id {
			return w, nil
		}
	}
	return Wanted{}, resource.ErrNotFound
}
func (m *memory) Save(_ context.Context, l Logo) error                 { m.logos[l.MerchantID] = l; return nil }
func (m *memory) Touch(context.Context, string, time.Time) error       { return nil }
func (m *memory) Remove(context.Context, audit.Actor, string) error    { return nil }
func (m *memory) Requested(context.Context, audit.Actor, string) error { return nil }

func TestServicePausesWhenCreditsRunOut(t *testing.T) {
	ctx := context.Background()
	s, c := newServer(t)
	now := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
	st := &memory{logos: map[string]Logo{}, want: []Wanted{{MerchantID: "a", Domain: "a.example"}, {MerchantID: "b", Domain: "b.example"}}}
	svc := NewService(st, func() time.Time { return now })
	var out bytes.Buffer
	run := func() *jobs.Run {
		r := jobs.NewRun(slog.New(slog.NewTextHandler(&out, nil)))
		if err := svc.Run(ctx, r); err != nil {
			t.Fatal(err)
		}
		return r
	}
	if !run().WasIdle() || len(s.asked) != 0 {
		t.Error("asked while off")
	}
	svc.Use(c)
	s.status = 402
	run()
	if st := svc.State(); len(s.asked) != 1 || st.Pause != PauseOutOfCredits || !st.Until.Equal(time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("asked %v, state %+v", s.asked, st)
	}
	if _, err := svc.Refresh(ctx, audit.System, "a"); !errors.Is(err, ErrOutOfCredits) {
		t.Errorf("refresh while paused: %v", err)
	}
	s.status = 200
	run()
	if len(s.asked) != 1 {
		t.Error("asked again in the same month")
	}
	now = time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	if r := run(); r.Counts()["stored"] != 2 || len(st.logos["a"].Image) == 0 {
		t.Errorf("next month: %v", r.Counts())
	}
	if !run().WasIdle() || len(s.asked) != 3 {
		t.Errorf("a stored logo was looked up again: %v", s.asked)
	}
	// A refused key waits for a new one.
	delete(st.logos, "a")
	s.status = 401
	run()
	now = now.AddDate(1, 0, 0)
	if svc.State().Pause != PauseKeyRefused {
		t.Errorf("state %+v", svc.State())
	}
	svc.Use(c)
	if svc.State().Pause != PauseNone {
		t.Error("a new key did not end the pause")
	}
	if strings.Contains(out.String(), "a.example") || strings.Contains(out.String(), testKey) {
		t.Error("the log names a website or the key")
	}
}

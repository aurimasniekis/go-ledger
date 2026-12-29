package main

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/png"
	"log/slog"
	"strings"
	"sync"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/logos"
	"github.com/aurimasniekis/go-ledger/internal/store"
	presentationstore "github.com/aurimasniekis/go-ledger/internal/store/presentation"
)

type shownView struct {
	Redacted bool
	Title    *struct{ Value, Origin string }
	Branch   *struct{ Value, Origin string }
	Merchant *struct {
		ID      *string
		Name    string
		LogoURL *string `json:"logo_url"`
	}
	Category *struct {
		Name, Color, Origin string
		ParentName          *string `json:"parent_name"`
	}
	Labels  []struct{ Name, Color, Origin string }
	FeeOf   *struct{ ID *string } `json:"fee_of"`
	Fees    []string
	Reading string
}

// call makes a request and decodes the JSON answer into out (nil: ignore it).
func (f *apiFixture) call(t *testing.T, method, path, body string, hdr map[string]string, want int, out any) string {
	t.Helper()
	rec := f.do(method, "/api/v1"+path, body, hdr)
	if rec.Code != want {
		t.Fatalf("%s %s: %d, want %d: %s", method, path, rec.Code, want, rec.Body.String())
	}
	if out != nil {
		if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
			t.Fatal(err)
		}
	}
	return rec.Body.String()
}

func (f *apiFixture) shown(t *testing.T, id string, hdr map[string]string) shownView {
	t.Helper()
	var out struct{ Presentation shownView }
	f.call(t, "GET", "/transactions/"+id, "", hdr, 200, &out)
	return out.Presentation
}

func TestTransactionPresentation(t *testing.T) {
	f := newAPIFixture(t)
	bank := importFakeBank(t, f)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	token := func(grants string) map[string]string {
		return map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": grants}
	}
	rent, shop, salary := string(bank.tx(t, "RENT 2026-10").ID), string(bank.tx(t, "CARD PURCHASE BOOKSHOP").ID), string(bank.tx(t, "SALARY OCTOBER").ID)

	// Nothing stored: a readable title made from the bank's text.
	v := f.shown(t, rent, admin)
	if v.Title == nil || v.Title.Origin != "fallback" || v.Reading != "off" || v.Redacted {
		t.Fatalf("fresh transaction: %+v", v)
	}
	var changed struct {
		TransactionID string `json:"transaction_id"`
		Presentation  shownView
	}
	f.call(t, "PUT", "/transactions/"+rent+"/details/title", `{"value":"Our  flat"}`, admin, 200, &changed)
	if changed.TransactionID != rent || changed.Presentation.Title.Value != "Our flat" || changed.Presentation.Title.Origin != "user" {
		t.Errorf("after the change: %+v", changed)
	}
	f.call(t, "PUT", "/transactions/"+shop+"/details/branch", `{"value":"Riverside"}`, admin, 200, nil)
	f.call(t, "PUT", "/transactions/"+shop+"/details/kind", `{"value":"fee"}`, admin, 200, nil)
	f.call(t, "PUT", "/transactions/"+shop+"/fee-of", `{"payment_id":"`+rent+`"}`, admin, 200, nil)
	if v := f.shown(t, rent, admin); len(v.Fees) != 1 || v.Fees[0] != shop {
		t.Errorf("fees of the payment: %+v", v)
	}

	// Colors and icons: one is chosen when none is given.
	food := f.orgCreate(t, "categories", `{"name":"Food","color":"green","icon":"mdi:basket"}`)
	child := f.orgCreate(t, "categories", `{"name":"Books","parent_id":"`+food+`"}`)
	label := f.orgCreate(t, "labels", `{"name":"Home"}`)
	f.orgSetCategory(t, "transaction", shop, child)
	f.call(t, "PUT", "/organisation/transaction/"+shop+"/labels/"+label, "", admin, 200, nil)
	v = f.shown(t, shop, admin)
	if c := v.Category; c == nil || c.Name != "Books" || c.ParentName == nil || *c.ParentName != "Food" || c.Color == "" || c.Origin != "user" {
		t.Errorf("category: %+v", c)
	}
	if len(v.Labels) != 1 || v.Labels[0].Name != "Home" || v.Labels[0].Color == "" {
		t.Errorf("labels: %+v", v.Labels)
	}

	// Without banking:read nothing made from bank text leaves the server, and
	// without organisation:read no category or label.
	raw := f.call(t, "GET", "/transactions", "", token("connections:read,organisation:read,merchants:read"), 200, nil)
	for _, s := range []string{"Our flat", "Riverside", "BOOKSHOP", "Bookshop"} {
		if strings.Contains(raw, s) {
			t.Errorf("%q left the server without banking:read", s)
		}
	}
	if !strings.Contains(raw, "Books") {
		t.Error("the category is missing with organisation:read")
	}
	raw = f.call(t, "GET", "/transactions", "", token("connections:read,banking:read"), 200, nil)
	if strings.Contains(raw, "Home") || strings.Contains(raw, "Our flat") {
		t.Error("labels without organisation:read, or a title without merchants:read")
	}

	// Filters and search.
	list := func(query string) string {
		return strings.Join(idsOf(t, []byte(f.call(t, "GET", "/transactions?"+query, "", admin, 200, nil)), "id"), ",")
	}
	for query, want := range map[string]string{
		"category_id=" + food: shop, "label_id=" + label: shop, "kind=fee": shop, "q=our+flat": rent, "q=riverside": shop,
		"origin=user&date[gte]=2026-01-01&kind=fee": shop, "reading=waiting": "", "reading=asked": "", "category_id=none&category_id=" + food + "&kind=fee": shop,
		"category_id=none&kind=fee": "",
	} {
		if got := list(query); got != want {
			t.Errorf("%s: %s, want %s", query, got, want)
		}
	}
	all, none, off := list("limit=200"), list("limit=200&category_id=none"), list("limit=200&reading=off")
	if off != all || strings.Contains(none, shop) || len(none) != len(all)-len(shop)-1 {
		t.Errorf("all %d, without a category %d, off %d", len(all), len(none), len(off))
	}
	if counted := list("limit=200&counted=true"); strings.Contains(counted, string(bank.tx(t, "CARD PURCHASE LONDON").ID)) == !bank.tx(t, "CARD PURCHASE LONDON").Countable() {
		t.Error("counted does not follow countable")
	}

	// What a spending line leaves out, and one currency at a time.
	f.call(t, "PUT", "/transactions/"+rent+"/details/kind", `{"value":"cash"}`, admin, 200, nil)
	if got := list("set_apart=true"); got != rent {
		t.Errorf("set apart: %s, want %s", got, rent)
	}
	if got := list("limit=200&set_apart=false"); strings.Contains(got, rent) || !strings.Contains(got, shop) {
		t.Errorf("not set apart: %s", got)
	}
	cur := bank.tx(t, "RENT 2026-10").Amount.Currency().Code()
	if got := list("set_apart=true&currency=" + cur); got != rent {
		t.Errorf("in %s: %s", cur, got)
	}
	if got := list("limit=200&currency=JPY"); got != "" {
		t.Errorf("in JPY: %s", got)
	}
	f.call(t, "GET", "/transactions?currency=euros", "", admin, 400, nil)

	// Refusals.
	for _, c := range []struct {
		method, path, body string
		hdr                map[string]string
		code               int
		want               string
	}{
		{"PUT", "/transactions/" + rent + "/details/colour", `{"value":"x"}`, admin, 404, ""},
		{"PUT", "/transactions/" + rent + "/details/kind", `{"value":"party"}`, admin, 400, "value"},
		{"PUT", "/transactions/" + rent + "/details/title", `{"value":"` + strings.Repeat("x", 121) + `"}`, admin, 400, "value"},
		{"PUT", "/transactions/" + rent + "/details/title", `{"value":"x"}`, token("organisation:write"), 403, "banking:read"},
		{"PUT", "/transactions/" + salary + "/fee-of", `{"payment_id":"` + shop + `"}`, admin, 409, "fee_of_fee"},
		{"PUT", "/transactions/" + salary + "/fee-of", `{}`, admin, 400, "payment_id"},
		{"DELETE", "/transactions/" + salary + "/details/title", "", admin, 404, ""},
		{"GET", "/transactions?label_id=" + label, "", token("connections:read"), 403, "organisation:read"},
		{"GET", "/transactions?origin=user", "", token("connections:read"), 403, "organisation:read"},
		{"GET", "/transactions?reading=maybe", "", admin, 400, "reading"},
	} {
		if got := f.call(t, c.method, c.path, c.body, c.hdr, c.code, nil); !strings.Contains(got, c.want) {
			t.Errorf("%s %s: %s", c.method, c.path, got)
		}
	}

	// Undo, and what a person set survives the next refresh.
	f.call(t, "DELETE", "/transactions/"+shop+"/fee-of", "", admin, 200, nil)
	bank.refresh(t)
	if v := f.shown(t, rent, admin); v.Title.Value != "Our flat" || len(v.Fees) != 0 {
		t.Errorf("after a refresh: %+v", v)
	}
	f.call(t, "DELETE", "/transactions/"+rent+"/details/title", "", admin, 200, &changed)
	if changed.Presentation.Title.Origin != "fallback" {
		t.Errorf("after the reset: %+v", changed.Presentation.Title)
	}
	// The log names no value.
	if strings.Contains(f.log.String(), "Our flat") || strings.Contains(f.log.String(), "Riverside") {
		t.Error("the log holds a title or branch")
	}
}

type fakeLogos struct {
	mu    sync.Mutex
	asked []string
}

func (l *fakeLogos) Fetch(_ context.Context, domain, _ string) (logos.Picture, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.asked = append(l.asked, domain)
	var b bytes.Buffer
	_ = png.Encode(&b, image.NewGray(image.Rect(0, 0, 2, 2)))
	return logos.Picture{PNG: b.Bytes(), ETag: "e"}, nil
}

// The logos group is live: turning it on with a key looks up the merchants
// with a website, and the picture is served from here.
func TestLogosAreLive(t *testing.T) {
	f := newAPIFixture(t)
	fake := &fakeLogos{}
	var keys []string
	live := newLogosLive(presentationstore.New(f.db, store.NewAuditLog(f.db), nil), slog.New(slog.DiscardHandler), func(key string) logos.Fetcher {
		keys = append(keys, key)
		return fake
	})
	t.Cleanup(bindLogos(f.settings, live))
	admin := f.admin()
	bank := importFakeBank(t, f)
	tx := bank.tx(t, "CARD PURCHASE BOOKSHOP")

	var m struct {
		ID, Domain string
		Version    int64
		LogoURL    *string `json:"logo_url"`
	}
	f.call(t, "POST", "/merchants", `{"display_name":"Corner Books"}`, admin, 201, &m)
	f.call(t, "PATCH", "/merchants/"+m.ID, `{"version":1,"domain":"https://www.books.example/shop?x=1"}`, admin, 200, &m)
	if m.Domain != "books.example" {
		t.Errorf("domain %q", m.Domain)
	}
	f.call(t, "PATCH", "/merchants/"+m.ID, `{"version":2,"domain":"10.0.0.1"}`, admin, 400, nil)
	f.call(t, "PUT", "/transactions/"+string(tx.ID)+"/merchant/review", `{"decision":"corrected","merchant_id":"`+m.ID+`"}`, admin, 200, nil)
	if got := f.call(t, "POST", "/merchants/"+m.ID+"/logo/refresh", "", admin, 409, nil); !strings.Contains(got, "logos_off") {
		t.Errorf("refresh in a fixture without a key: %s", got)
	}

	if code, _, raw := f.settingsCall("PATCH", "/api/v1/settings/logos", `{"enabled":true,"api_key":"sk_sentinel_0123456789"}`, "1", admin); code != 200 || strings.Contains(raw, "sk_sentinel") {
		t.Fatalf("turn on: %d %s", code, raw)
	}
	if len(keys) != 1 || keys[0] != "sk_sentinel_0123456789" || !live.State().Enabled {
		t.Fatalf("keys %v, state %+v", keys, live.State())
	}
	if err := live.Run(t.Context(), jobs.NewRun(slog.New(slog.DiscardHandler))); err != nil {
		t.Fatal(err)
	}
	if len(fake.asked) != 1 || fake.asked[0] != "books.example" {
		t.Fatalf("asked %v", fake.asked)
	}
	v := f.shown(t, string(tx.ID), admin)
	if v.Merchant == nil || v.Merchant.Name != "Corner Books" || v.Merchant.LogoURL == nil {
		t.Fatalf("merchant %+v", v.Merchant)
	}
	rec := f.do("GET", *v.Merchant.LogoURL, "", admin)
	h := rec.Header()
	if rec.Code != 200 || h.Get("Content-Type") != "image/png" || !strings.Contains(h.Get("Cache-Control"), "immutable") || h.Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("logo: %d %v", rec.Code, h)
	}
	hdr := map[string]string{"If-None-Match": h.Get("ETag")}
	for k, v := range admin {
		hdr[k] = v
	}
	if rec := f.do("GET", *v.Merchant.LogoURL, "", hdr); rec.Code != 304 || rec.Body.Len() != 0 {
		t.Errorf("unchanged: %d", rec.Code)
	}
	// Search finds a transaction by its merchant's name too.
	if got := f.call(t, "GET", "/transactions?q=corner+books", "", admin, 200, nil); !strings.Contains(got, string(tx.ID)) {
		t.Error("the merchant's name does not find its transaction")
	}
	f.call(t, "DELETE", "/merchants/"+m.ID+"/logo", "", admin, 204, nil)
	f.call(t, "GET", "/merchants/"+m.ID+"/logo", "", admin, 404, nil)
	if src := live.source(); !src.Enabled || src.Attribution == nil || len(src.SendsOffMachine) != 1 {
		t.Errorf("source %+v", src)
	}
}

func TestMeSaysWhetherIconsAreOn(t *testing.T) {
	f := newAPIFixture(t)
	var me struct{ Appearance struct{ Icons bool } }
	f.call(t, "GET", "/me", "", map[string]string{"X-Test-User": f.ids["bob"]}, 200, &me)
	if !me.Appearance.Icons {
		t.Error("icons are on by default")
	}
}

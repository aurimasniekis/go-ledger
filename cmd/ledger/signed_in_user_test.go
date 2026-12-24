package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/users"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
)

// A session request may name the user it is meant for (ADR-0117): the header can only refuse.
func TestRequestForAnotherUserIsRefused(t *testing.T) {
	e := newSignInEnv(t, nil)
	b, cur := e.signIn("alice")
	mine := cur.UserID
	// The user a page still holds after somebody else signed in.
	const other = "01ARZ3NDEKTSV4RRFFQ69G5FAV"
	as := func(id string) map[string]string { return map[string]string{httpapi.UserHeader: id} }
	refused := func(what string, code int, body string) {
		t.Helper()
		if code != http.StatusConflict || !strings.Contains(body, `"code":"signed_in_user_changed"`) {
			t.Errorf("%s: %d %s", what, code, body)
		}
		if strings.Contains(body, "alice") || strings.Contains(body, mine) {
			t.Errorf("%s: the refusal names the signed-in user: %s", what, body)
		}
	}
	created := func(prefix string) (n int) {
		t.Helper()
		list, err := e.parts.users.List(context.Background(), users.ListFilter{Limit: 50})
		if err != nil {
			t.Fatal(err)
		}
		for _, u := range list {
			if strings.HasPrefix(u.Username, prefix) {
				n++
			}
		}
		return n
	}
	create := func(name string, hdr map[string]string) (int, string) {
		w := e.req("POST", "/api/v1/users", `{"username":"`+name+`","role":"read-only"}`, b, hdr)
		return w.Code, w.Body.String()
	}

	// Missing, as before, and matching.
	for name, hdr := range map[string]map[string]string{"missing": nil, "match": as(mine)} {
		if w := e.req("GET", "/api/v1/users", "", b, hdr); w.Code != http.StatusOK {
			t.Errorf("read, %s: %d %s", name, w.Code, w.Body.String())
		}
		if c, body := create("ok-"+name, hdr); c != http.StatusCreated {
			t.Errorf("write, %s: %d %s", name, c, body)
		}
	}
	// Mismatch and malformed values.
	for name, id := range map[string]string{
		"mismatch": other, "empty": "", "not an id": "nobody", "lower case": strings.ToLower(mine),
		"a list": mine + "," + mine, "too long": strings.Repeat("A", 4096),
	} {
		w := e.req("GET", "/api/v1/users", "", b, as(id))
		refused("read, "+name, w.Code, w.Body.String())
		c, body := create("no-write", as(id))
		refused("write, "+name, c, body)
	}
	// Repeated, though the first value matches.
	twice := httptest.NewRequest("GET", "/api/v1/users", nil)
	twice.AddCookie(&http.Cookie{Name: httpapi.SessionCookie, Value: b.cookie})
	twice.Header.Add(httpapi.UserHeader, mine)
	twice.Header.Add(httpapi.UserHeader, other)
	r := httptest.NewRecorder()
	e.srv.Handler().ServeHTTP(r, twice)
	refused("repeated", r.Code, r.Body.String())
	// Also without the CSRF token of this session: the answer names the reason.
	w := e.req("POST", "/api/v1/users", `{"username":"no-csrf","role":"read-only"}`, &browser{cookie: b.cookie}, as(other))
	refused("write without CSRF token", w.Code, w.Body.String())
	if n := created("no-"); n != 0 {
		t.Errorf("%d users were created by refused requests", n)
	}
	if strings.Contains(e.log.String(), other) {
		t.Error("the header's value reached the log")
	}

	// Sign-out names its person too: with an old id nobody is signed out.
	w = e.req("POST", "/api/v1/auth/sign-out", "", b, as(other))
	refused("sign-out", w.Code, w.Body.String())
	if w := e.req("GET", "/api/v1/users", "", b, nil); w.Code != http.StatusOK {
		t.Errorf("read after a refused sign-out: %d %s", w.Code, w.Body.String())
	}

	// Sign-in and the session read work with an old id.
	if w := e.req("POST", "/api/v1/auth/sign-in", signInBody("alice", testPassword), nil, as(other)); w.Code != http.StatusOK {
		t.Errorf("sign-in: %d %s", w.Code, w.Body.String())
	}
	if w := e.req("GET", "/api/v1/auth/session", "", b, as(other)); w.Code != http.StatusOK {
		t.Errorf("session read: %d %s", w.Code, w.Body.String())
	}
	// Sign-out works with a matching header, and without one as before.
	for name, hdr := range map[string]map[string]string{"match": as(mine), "missing": nil} {
		b, _ := e.signIn("alice")
		if w := e.req("POST", "/api/v1/auth/sign-out", "", b, hdr); w.Code != http.StatusNoContent {
			t.Errorf("sign-out, %s: %d %s", name, w.Code, w.Body.String())
		}
	}
}

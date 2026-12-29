package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
)

// Error codes of the merchant record routes (task M1, ADR-0058). A stale
// version is the usual version_conflict.
const (
	// CodeMerchantAliasTaken (409): the alias (or the new display name) already
	// names another merchant; merge the two, or remove the alias there.
	CodeMerchantAliasTaken Code = "merchant_alias_taken"
	// CodeMerchantArchived (409): the merchant is archived or merged, and
	// nothing new is attached to it.
	CodeMerchantArchived Code = "merchant_archived"
	// CodeMerchantInUse (409): decisions or assignments refer to the merchant,
	// so it cannot be deleted; archive or merge it.
	CodeMerchantInUse Code = "merchant_in_use"
)

type merchantAliasJSON struct {
	ID        string                `json:"id"`
	Name      string                `json:"name"`
	Key       string                `json:"key"`
	Origin    merchants.AliasOrigin `json:"origin"`
	CreatedAt time.Time             `json:"created_at"`
}

// merchantRecordJSON is a merchant record: a stable id, the name to show and
// the alias names transactions are matched by.
type merchantRecordJSON struct {
	ID          string `json:"id"`
	DisplayName string `json:"display_name"`
	// Domain is the merchant's website, which its logo is looked up by, or
	// null; DomainOrigin says who set it (user or model).
	Domain       *string             `json:"domain"`
	DomainOrigin *string             `json:"domain_origin"`
	Aliases      []merchantAliasJSON `json:"aliases"`
	Archived     bool                `json:"archived"`
	ArchivedAt   *time.Time          `json:"archived_at"`
	// MergedInto is the merchant this one was merged into, or null.
	MergedInto *string   `json:"merged_into"`
	Version    int64     `json:"version"`
	CreatedAt  time.Time `json:"created_at"`
	UpdatedAt  time.Time `json:"updated_at"`
}

func toMerchantRecordJSON(e merchants.Entity) merchantRecordJSON {
	out := merchantRecordJSON{ID: e.ID, DisplayName: e.DisplayName, Domain: strPtr(e.Domain), DomainOrigin: strPtr(string(e.DomainOrigin)), Aliases: []merchantAliasJSON{}, Archived: e.Archived(), ArchivedAt: e.ArchivedAt,
		MergedInto: strPtr(e.MergedInto), Version: e.Version, CreatedAt: e.CreatedAt, UpdatedAt: e.UpdatedAt}
	for _, a := range e.Aliases {
		out.Aliases = append(out.Aliases, merchantAliasJSON{ID: a.ID, Name: a.Name, Key: a.Key, Origin: a.Origin, CreatedAt: a.CreatedAt})
	}
	return out
}

// merchantUsageJSON is what uses a merchant (ADR-0105). decisions,
// assignments and merged_merchants keep it from being deleted; transactions
// counts the bank transactions that resolve to it (GET
// /transactions?merchant_id= lists them).
type merchantUsageJSON struct {
	Transactions    int `json:"transactions"`
	Decisions       int `json:"decisions"`
	Assignments     int `json:"assignments"`
	MergedMerchants int `json:"merged_merchants"`
}

// listedMerchantJSON is a merchant record as the list and the read give it:
// with its usage and its category and labels. category and labels need
// organisation:read: without it they are null and empty and
// organisation_redacted is true.
type listedMerchantJSON struct {
	merchantRecordJSON
	// LogoURL is Ledger's own address of the stored logo, or null.
	LogoURL              *string           `json:"logo_url"`
	Usage                merchantUsageJSON `json:"usage"`
	Category             *categoryRefJSON  `json:"category"`
	Labels               []categoryRefJSON `json:"labels"`
	OrganisationRedacted bool              `json:"organisation_redacted"`
}

// logoVersions is the part of the presentation store the merchant list needs.
type logoVersions interface {
	LogoVersions(ctx context.Context, merchantIDs []string) (map[string]string, error)
}

// listedMerchants adds usage and organisation to es, in a fixed number of
// queries for the whole page.
func listedMerchants(r *http.Request, st merchants.EntityStore, org organisation.Store, logos logoVersions, es []merchants.Entity) ([]listedMerchantJSON, error) {
	ids := make([]string, len(es))
	for i, e := range es {
		ids[i] = e.ID
	}
	usage, err := st.Usage(r.Context(), ids)
	if err != nil {
		return nil, err
	}
	var versions map[string]string
	if logos != nil {
		if versions, err = logos.LogoVersions(r.Context(), ids); err != nil {
			return nil, err
		}
	}
	p, _ := authz.FromContext(r.Context())
	visible := p.Allows(grantOrganisationRead)
	var sums map[string]organisation.Summary
	if visible && org != nil && len(ids) > 0 {
		if sums, err = org.Summaries(r.Context(), organisation.ObjectMerchant, ids); err != nil {
			return nil, err
		}
	}
	out := make([]listedMerchantJSON, len(es))
	for i, e := range es {
		u := usage[e.ID]
		item := listedMerchantJSON{merchantRecordJSON: toMerchantRecordJSON(e), LogoURL: logoURL(e.ID, versions[e.ID]), Labels: []categoryRefJSON{}, OrganisationRedacted: !visible,
			Usage: merchantUsageJSON{Transactions: u.Transactions, Decisions: u.Decisions, Assignments: u.Assignments, MergedMerchants: u.MergedMerchants}}
		if sum, ok := sums[e.ID]; ok {
			if c := sum.Category; c != nil {
				item.Category = &categoryRefJSON{ID: c.ID, Name: c.Name}
			}
			for _, l := range sum.Labels {
				item.Labels = append(item.Labels, categoryRefJSON{ID: l.ID, Name: l.Name})
			}
		}
		out[i] = item
	}
	return out, nil
}

func merchantRecordError(err error) error {
	var rules *sorting.InUseError
	var conflict *sorting.ConflictError
	switch {
	case errors.As(err, &rules), errors.As(err, &conflict):
		return sortingError(err)
	case errors.Is(err, merchants.ErrAliasTaken):
		return &Error{Status: http.StatusConflict, Code: CodeMerchantAliasTaken, Message: err.Error(), Cause: err}
	case errors.Is(err, merchants.ErrArchived), errors.Is(err, merchants.ErrMerged):
		return &Error{Status: http.StatusConflict, Code: CodeMerchantArchived, Message: err.Error(), Cause: err}
	case errors.Is(err, merchants.ErrInUse), errors.Is(err, merchants.ErrMergedAway):
		return &Error{Status: http.StatusConflict, Code: CodeMerchantInUse, Message: err.Error(), Cause: err}
	case errors.Is(err, merchants.ErrMergeSelf):
		return Validation("merchant_id", err.Error())
	case errors.Is(err, merchants.ErrNoAlias):
		return NotFound(err.Error())
	}
	return merchantError(err)
}

var merchantsListSpec = ListSpec{Filters: map[string]FilterSpec{
	"archived": {Ops: []FilterOp{OpEq}, Check: func(v string) error {
		if v != "true" && v != "false" {
			return errors.New("archived must be true or false")
		}
		return nil
	}},
}}

// decodeStrictObject decodes a JSON object whose members are all named in
// allowed, reporting unknown members as field errors.
func decodeStrictObject(r *http.Request, allowed ...string) (map[string]json.RawMessage, []commitments.FieldError, error) {
	doc, err := decodeObject(r)
	if err != nil {
		return nil, nil, err
	}
	var errs []commitments.FieldError
	var unknown []string
	for k := range doc {
		if !slices.Contains(allowed, k) {
			unknown = append(unknown, k)
		}
	}
	slices.Sort(unknown)
	for _, k := range unknown {
		errs = append(errs, commitments.FieldError{Field: k, Message: "unknown field " + k})
	}
	return doc, errs, nil
}

// stringMember reads a required string member.
func stringMember(doc map[string]json.RawMessage, key string) (string, []commitments.FieldError) {
	raw, ok := doc[key]
	if !ok || isJSONNull(raw) {
		return "", []commitments.FieldError{{Field: key, Message: key + " is required"}}
	}
	var s string
	if json.Unmarshal(raw, &s) != nil {
		return "", []commitments.FieldError{{Field: key, Message: key + " must be a string"}}
	}
	return s, nil
}

// registerMerchantRecords registers the merchant record routes (task M1,
// ADR-0058, decision D-MER 1a): list, create, read, rename (PATCH), archive,
// unarchive, delete, aliases and merge. Merchant names and aliases derive
// from bank text, so the grants are the administrator-only merchants grants,
// like the rest of the merchant routes (ADR-0051).
func registerMerchantRecords(s *Server, st merchants.EntityStore, org organisation.Store, logos logoVersions) {
	item := MerchantsPath + "/{id}"
	failed := func(w http.ResponseWriter, r *http.Request, id string, err error) {
		var vc *resource.VersionConflictError
		if errors.As(err, &vc) {
			if cur, gerr := st.GetEntity(r.Context(), id); gerr == nil {
				WriteError(w, r, VersionConflict(cur.Version, toMerchantRecordJSON(cur)))
				return
			}
		}
		WriteError(w, r, merchantRecordError(err))
	}
	ok := func(w http.ResponseWriter, status int, e merchants.Entity) {
		SetVersion(w, e.Version)
		WriteJSON(w, status, toMerchantRecordJSON(e))
	}

	s.HandleAPI("GET "+MerchantsPath, Requires(grantMerchantsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q, err := ParseList(r, merchantsListSpec)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		f := merchants.EntityFilter{After: q.After, Limit: q.Limit}
		if v := q.Filter("archived", OpEq); len(v) == 1 {
			f.Archived = v[0] == "true"
		} else if len(v) > 1 {
			WriteError(w, r, Validation("archived", "archived must be given once"))
			return
		}
		items, err := st.ListEntities(r.Context(), f)
		if err != nil {
			WriteError(w, r, merchantRecordError(err))
			return
		}
		// The lookahead item only says that a next page exists: nothing is
		// read for it.
		shown := items
		if len(shown) > q.Limit {
			shown = shown[:q.Limit]
		}
		out, err := listedMerchants(r, st, org, logos, shown)
		if err != nil {
			WriteError(w, r, merchantRecordError(err))
			return
		}
		page := NewPage(out, q, func(m listedMerchantJSON) string { return m.ID })
		if len(items) > q.Limit {
			c := q.Cursor(out[len(out)-1].ID)
			page.NextCursor = &c
		}
		WriteJSON(w, http.StatusOK, page)
	}))

	s.HandleAPI("POST "+MerchantsPath, Requires(grantMerchantsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		doc, errs, err := decodeStrictObject(r, "display_name", "aliases")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		name, ferrs := stringMember(doc, "display_name")
		errs = append(errs, ferrs...)
		var aliases []string
		if raw, ok := doc["aliases"]; ok && !isJSONNull(raw) {
			if json.Unmarshal(raw, &aliases) != nil {
				errs = append(errs, commitments.FieldError{Field: "aliases", Message: "aliases must be an array of strings"})
			}
		}
		if len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		e, err := st.CreateEntity(r.Context(), matchActor(r), name, aliases)
		if err != nil {
			WriteError(w, r, merchantRecordError(err))
			return
		}
		w.Header().Set("Location", MerchantsPath+"/"+e.ID)
		ok(w, http.StatusCreated, e)
	}))

	s.HandleAPI("GET "+item, Requires(grantMerchantsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e, err := st.GetEntity(r.Context(), r.PathValue("id"))
		if err != nil {
			WriteError(w, r, merchantRecordError(err))
			return
		}
		out, err := listedMerchants(r, st, org, logos, []merchants.Entity{e})
		if err != nil {
			WriteError(w, r, merchantRecordError(err))
			return
		}
		SetVersion(w, e.Version)
		WriteJSON(w, http.StatusOK, out[0])
	}))

	// PATCH is a JSON Merge Patch of display_name and domain (null or "" takes
	// the website away).
	s.HandleAPI("PATCH "+item, Requires(grantMerchantsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		patch, err := DecodeMergePatch(r, "version", "display_name", "domain")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		var bodyVersion *int64
		if patch.Has("version") {
			var v int64
			if patch.IsNull("version") || patch.Decode("version", &v) != nil {
				WriteError(w, r, Validation("version", "version must be a positive integer"))
				return
			}
			bodyVersion = &v
		}
		expected, err := ExpectedVersion(r, bodyVersion)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		id := r.PathValue("id")
		cur, err := st.GetEntity(r.Context(), id)
		if err != nil {
			WriteError(w, r, merchantRecordError(err))
			return
		}
		if cur.Version != expected {
			WriteError(w, r, VersionConflict(cur.Version, toMerchantRecordJSON(cur)))
			return
		}
		var change merchants.EntityChange
		if patch.Has("display_name") {
			name, errs := stringMember(map[string]json.RawMessage(patch), "display_name")
			if len(errs) > 0 {
				WriteError(w, r, fieldErrors(errs))
				return
			}
			change.DisplayName = &name
		}
		if patch.Has("domain") {
			domain := ""
			if !patch.IsNull("domain") && patch.Decode("domain", &domain) != nil {
				WriteError(w, r, Validation("domain", "domain must be a string or null"))
				return
			}
			change.Domain = &domain
		}
		e, err := st.UpdateEntity(r.Context(), matchActor(r), id, expected, change)
		if err != nil {
			failed(w, r, id, err)
			return
		}
		ok(w, http.StatusOK, e)
	}))

	archive := func(archived bool) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			expected, err := ExpectedVersion(r, nil)
			if err != nil {
				WriteError(w, r, err)
				return
			}
			id := r.PathValue("id")
			e, err := st.SetEntityArchived(r.Context(), matchActor(r), id, expected, archived)
			if err != nil {
				failed(w, r, id, err)
				return
			}
			ok(w, http.StatusOK, e)
		})
	}
	s.HandleAPI("POST "+item+"/archive", Requires(grantMerchantsWrite), archive(true))
	s.HandleAPI("POST "+item+"/unarchive", Requires(grantMerchantsWrite), archive(false))

	s.HandleAPI("DELETE "+item, Requires(grantMerchantsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		expected, err := ExpectedVersion(r, nil)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		id := r.PathValue("id")
		if err := st.DeleteEntity(r.Context(), matchActor(r), id, expected); err != nil {
			failed(w, r, id, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))

	s.HandleAPI("POST "+item+"/aliases", Requires(grantMerchantsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		doc, errs, err := decodeStrictObject(r, "name")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		name, ferrs := stringMember(doc, "name")
		if errs = append(errs, ferrs...); len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		e, err := st.AddAlias(r.Context(), matchActor(r), r.PathValue("id"), name)
		if err != nil {
			WriteError(w, r, merchantRecordError(err))
			return
		}
		ok(w, http.StatusOK, e)
	}))

	s.HandleAPI("DELETE "+item+"/aliases/{alias_id}", Requires(grantMerchantsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e, err := st.RemoveAlias(r.Context(), matchActor(r), r.PathValue("id"), r.PathValue("alias_id"))
		if err != nil {
			WriteError(w, r, merchantRecordError(err))
			return
		}
		ok(w, http.StatusOK, e)
	}))

	// POST .../merge merges the merchant named in the body into this one
	// (If-Match: this merchant's version; merchant_version, optional: the
	// version of the one named).
	s.HandleAPI("POST "+item+"/merge", Requires(grantMerchantsWrite), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		expected, err := ExpectedVersion(r, nil)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		doc, errs, err := decodeStrictObject(r, "merchant_id", "merchant_version")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		from, ferrs := stringMember(doc, "merchant_id")
		if errs = append(errs, ferrs...); len(errs) == 0 && !resource.ValidID(from) {
			errs = append(errs, commitments.FieldError{Field: "merchant_id", Message: "merchant_id must be an identifier"})
		}
		var fromVersion int64 // 0: the request names none
		if raw, ok := doc["merchant_version"]; ok {
			if isJSONNull(raw) || json.Unmarshal(raw, &fromVersion) != nil || fromVersion < 1 {
				errs = append(errs, commitments.FieldError{Field: "merchant_version", Message: "merchant_version must be a positive integer"})
			}
		}
		if len(errs) > 0 {
			WriteError(w, r, fieldErrors(errs))
			return
		}
		id := r.PathValue("id")
		res, err := st.Merge(r.Context(), matchActor(r), id, expected, from, fromVersion)
		var vc *resource.VersionConflictError
		if errors.Is(err, merchants.ErrSourceChanged) && errors.As(err, &vc) {
			// The reconciliation is of the merchant the body names, which field says.
			out := VersionConflict(vc.Current, nil)
			if cur, gerr := st.GetEntity(r.Context(), from); gerr == nil {
				out = VersionConflict(cur.Version, toMerchantRecordJSON(cur))
			}
			out.Field = "merchant_version"
			// The ETag stays that of the merchant the URL names, which was at
			// the expected version.
			out.etagVersion = expected
			WriteError(w, r, out)
			return
		}
		if err != nil {
			failed(w, r, id, err)
			return
		}
		SetVersion(w, res.Into.Version)
		WriteJSON(w, http.StatusOK, map[string]any{
			"merchant": toMerchantRecordJSON(res.Into),
			"moved": map[string]int{"aliases": res.Aliases, "decisions": res.Decisions, "enrichments": res.Enrichments,
				"categories": res.Categories, "labels": res.Labels},
			"kept":     res.Kept,
			"replaced": res.Replaced,
		})
	}))
}

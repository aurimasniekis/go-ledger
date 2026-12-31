package httpapi

import (
	"context"
	"errors"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/jobs"
)

// alertSubjectJSON names what an alert is about, for a person to read. It is
// read when the alert is, never stored with it, and only with the grant that
// shows the same name elsewhere (ADR-0125).
type alertSubjectJSON struct {
	Name string `json:"name"`
	// CommitmentID is the commitment of an occurrence or a commitment alert.
	CommitmentID string `json:"commitment_id,omitempty"`
	// EveryMonths is how often a proposed recurring cost repeats.
	EveryMonths int     `json:"every_months,omitempty"`
	LogoURL     *string `json:"logo_url,omitempty"`
	Icon        string  `json:"icon,omitempty"`
	Color       string  `json:"color,omitempty"`
}

// alertSubjects finds the names of one request's alerts, reading the banks and
// the proposals once at most.
type alertSubjects struct {
	d     Deps
	banks []bankconnect.View
	read  bool
}

func (s *alertSubjects) connections(ctx context.Context) ([]bankconnect.View, error) {
	if !s.read && s.d.Banking != nil {
		v, err := s.d.Banking.Snapshot(ctx)
		if err != nil {
			return nil, err
		}
		s.banks, s.read = v, true
	}
	return s.banks, nil
}

// alertJSONWith is the alert as the caller may see it, its subject named.
func alertJSONWith(ctx context.Context, s *alertSubjects, a alerts.Alert) (alertJSON, error) {
	out := toAlertJSON(ctx, a)
	var err error
	out.Subject, err = s.of(ctx, a)
	return out, err
}

// of returns the subject of a, or nil when there is nothing to name or the
// caller may not be told.
func (s *alertSubjects) of(ctx context.Context, a alerts.Alert) (*alertSubjectJSON, error) {
	p, _ := authz.FromContext(ctx)
	if g, ok := alertGrants[a.ObjectType]; !ok || g != (authz.Grant{}) && !p.Allows(g) {
		return nil, nil
	}
	out, err := s.find(ctx, p, a)
	if errors.Is(err, resource.ErrNotFound) {
		return nil, nil
	}
	return out, err
}

func (s *alertSubjects) find(ctx context.Context, p authz.Principal, a alerts.Alert) (*alertSubjectJSON, error) {
	switch a.ObjectType {
	case alerts.ObjectCommitment:
		return s.commitment(ctx, a.ObjectID)
	case alerts.ObjectOccurrence:
		if s.d.Occurrences == nil {
			return nil, nil
		}
		o, err := s.d.Occurrences.Get(ctx, a.ObjectID)
		if err != nil {
			return nil, err
		}
		return s.commitment(ctx, o.CommitmentID)
	case alerts.ObjectBudget:
		return s.budget(ctx, a.ObjectID)
	case alerts.ObjectProposal, alerts.ObjectMerchant:
		return s.proposal(ctx, a.Facts["proposal_id"])
	case alerts.ObjectTransaction:
		if !p.Allows(grantBankingRead) {
			return nil, nil
		}
		return s.shop(ctx, a.Facts["merchant_id"])
	case alerts.ObjectIncome:
		if s.d.Income == nil {
			return nil, nil
		}
		i, err := s.d.Income.Store.Get(ctx, a.ObjectID)
		if err != nil {
			return nil, err
		}
		return &alertSubjectJSON{Name: i.Name}, nil
	case alerts.ObjectBankConnection:
		return s.bank(ctx, p, a.ObjectID)
	case alerts.ObjectBankAccount:
		views, err := s.connections(ctx)
		if err != nil {
			return nil, err
		}
		for _, v := range views {
			for _, ac := range v.Accounts {
				if ac.Account.ID == banking.AccountID(a.ObjectID) {
					return &alertSubjectJSON{Name: strings.TrimSpace(ac.Account.Name + " (" + v.Connection.Institution.Name + ")")}, nil
				}
			}
		}
	case alerts.ObjectJob:
		name, subject, _ := strings.Cut(a.ObjectID, ":")
		def, ok := jobs.Lookup(domjobs.Name(name))
		if !ok {
			return nil, nil
		}
		out := &alertSubjectJSON{Name: def.Title}
		if subject != "" {
			b, err := s.bank(ctx, p, subject)
			if err != nil {
				return nil, err
			}
			if b != nil {
				out.Name += ", " + b.Name
			}
		}
		return out, nil
	}
	return nil, nil
}

func (s *alertSubjects) commitment(ctx context.Context, id string) (*alertSubjectJSON, error) {
	if s.d.Commitments == nil {
		return nil, nil
	}
	c, err := s.d.Commitments.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	return &alertSubjectJSON{Name: c.Name, CommitmentID: c.ID}, nil
}

// bank names a bank connection, only to who may read connections.
func (s *alertSubjects) bank(ctx context.Context, p authz.Principal, id string) (*alertSubjectJSON, error) {
	if !p.Allows(grantConnectionsRead) {
		return nil, nil
	}
	views, err := s.connections(ctx)
	if err != nil {
		return nil, err
	}
	for _, v := range views {
		if v.Connection.ID == banking.ConnectionID(id) {
			return &alertSubjectJSON{Name: v.Connection.Institution.Name}, nil
		}
	}
	return nil, nil
}

func (s *alertSubjects) budget(ctx context.Context, id string) (*alertSubjectJSON, error) {
	if s.d.Spending == nil || s.d.Spending.Budgets == nil {
		return nil, nil
	}
	b, err := s.d.Spending.Budgets.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	kind, target := organisation.KindCategory, b.CategoryID
	if target == "" {
		kind, target = organisation.KindLabel, b.LabelID
	}
	defs, err := definitionLooks(ctx, s.d.Spending.Query.Organisation, kind)
	if err != nil {
		return nil, err
	}
	d, ok := defs[target]
	if !ok {
		return nil, nil
	}
	out := &alertSubjectJSON{Name: d.Name, Color: string(d.Color)}
	if d.Icon != nil {
		out.Icon = *d.Icon
	}
	return out, nil
}

func (s *alertSubjects) proposal(ctx context.Context, id string) (*alertSubjectJSON, error) {
	if s.d.Spending == nil || s.d.Spending.Proposals.Store == nil {
		return nil, nil
	}
	all, err := s.d.Spending.Proposals.Store.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, p := range all {
		if p.ID != id {
			continue
		}
		out := &alertSubjectJSON{Name: p.Name}
		if p.MerchantID != "" {
			shop, err := s.shop(ctx, p.MerchantID)
			if err != nil && !errors.Is(err, resource.ErrNotFound) {
				return nil, err
			}
			if shop != nil {
				out = shop
			}
		}
		out.EveryMonths = p.EveryMonths
		return out, nil
	}
	return nil, nil
}

func (s *alertSubjects) shop(ctx context.Context, id string) (*alertSubjectJSON, error) {
	es, ok := s.d.Merchants.(interface {
		GetEntity(context.Context, string) (merchants.Entity, error)
	})
	if !ok || id == "" {
		return nil, nil
	}
	e, err := es.GetEntity(ctx, id)
	if err != nil {
		return nil, err
	}
	out := &alertSubjectJSON{Name: e.DisplayName}
	if s.d.Presentation != nil {
		logos, err := s.d.Presentation.LogoVersions(ctx, []string{id})
		if err != nil {
			return nil, err
		}
		out.LogoURL = logoURL(id, logos[id])
	}
	return out, nil
}

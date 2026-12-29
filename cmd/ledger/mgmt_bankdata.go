package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"strings"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// The bank data commands read imported accounts, balance snapshots and
// transactions through the Management API (ADR-0081). They need
// connections:read; the bank's own text (description, counterparty) also needs
// banking:read and shows as - without it. Nothing here writes.

// boolFlag reads an optional true|false flag value: nil when it was not given.
func boolFlag(fs *flag.FlagSet, name string) func() (*bool, error) {
	var v string
	fs.StringVar(&v, name, "", "")
	return func() (*bool, error) {
		switch v {
		case "":
			return nil, nil
		case "true", "false":
			b := v == "true"
			return &b, nil
		}
		return nil, fmt.Errorf("--%s must be true or false", name)
	}
}

func bankAccounts(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank accounts")
	l := addListFlags(fs)
	var f ledgerclient.BankAccountFilter
	var conns, provs, curs multi
	fs.Var(&conns, "connection-id", "")
	fs.Var(&provs, "provider", "")
	fs.Var(&curs, "currency", "")
	gone := boolFlag(fs, "no-longer-reported")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	var err error
	if f.NoLongerReported, err = gone(); err != nil {
		say(m.stderr, "bank accounts: "+err.Error())
		return 2
	}
	f.ConnectionIDs, f.Providers, f.Currencies = conns, provs, curs
	return runList(m, fs, nil, l, func(ctx context.Context, cl *ledgerclient.Client, o ledgerclient.ListOptions) (ledgerclient.Page[ledgerclient.BankAccountEntry], error) {
		f.ListOptions = o
		return cl.ListBankAccounts(ctx, f)
	}, []string{"ID", "BANK", "NAME", "CURRENCY", "HINT", "FRESHNESS", "BALANCES", "REPORTED"}, func(a ledgerclient.BankAccountEntry) []any {
		return []any{a.ID, a.Institution.Name, a.Name, a.Currency, deref(a.IdentifierHint), a.Freshness.State, balancesText(a.Balances), !a.NoLongerReported}
	})
}

// balancesText lists the latest balances with their type; a missing balance
// shows as unknown, never as zero.
func balancesText(bs []ledgerclient.BankBalance) string {
	if len(bs) == 0 {
		return "unknown"
	}
	parts := make([]string, len(bs))
	for i, b := range bs {
		parts[i] = b.Type + " " + money(b.Amount)
	}
	return strings.Join(parts, "; ")
}

func bankAccount(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank account")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		a, err := c.GetBankAccount(ctx, id)
		if err != nil {
			return err
		}
		return m.emit(a, func(w io.Writer) {
			p := func(k string, v any) { _, _ = fmt.Fprintf(w, "%-14s %s\n", k+":", printable(fmt.Sprint(v))) }
			p("id", a.ID)
			p("bank", a.Institution.Name)
			p("connection", a.ConnectionID+" ("+a.ConnectionStatus+", "+a.Provider+")")
			p("name", a.Name)
			p("currency", a.Currency)
			p("hint", deref(a.IdentifierHint))
			p("reported", !a.NoLongerReported)
			p("freshness", a.Freshness.State+" as of "+a.AsOf+", last success "+deref(a.Freshness.LastSuccessAt))
			p("balances", balancesText(a.Balances))
		})
	})
}

func bankBalances(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank balances")
	l := addListFlags(fs)
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		say(m.stderr, fs.Name()+": an account ID is required as the first argument")
		return 2
	}
	id := args[0]
	var f ledgerclient.BalanceSnapshotFilter
	var types multi
	fs.Var(&types, "type", "")
	fs.BoolVar(&f.Oldest, "oldest", false, "")
	fs.StringVar(&f.ObtainedFrom, "from", "", "")
	fs.StringVar(&f.ObtainedBefore, "before", "", "")
	if _, rc := m.parse(fs, args[1:], false); rc != 0 {
		return max(rc, 0)
	}
	f.Types = types
	return runList(m, fs, nil, l, func(ctx context.Context, cl *ledgerclient.Client, o ledgerclient.ListOptions) (ledgerclient.Page[ledgerclient.BalanceSnapshot], error) {
		f.ListOptions = o
		return cl.ListBankAccountBalances(ctx, id, f)
	}, []string{"ID", "TYPE", "AMOUNT", "REFERENCE DATE", "OBTAINED AT"}, func(b ledgerclient.BalanceSnapshot) []any {
		return []any{b.ID, b.Type, money(b.Amount), deref(b.ReferenceDate), b.ObtainedAt}
	})
}

func transactionsList(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("transactions list")
	l := addListFlags(fs)
	var f ledgerclient.BankTransactionFilter
	var accounts, statuses, states multi
	fs.Var(&accounts, "account-id", "")
	fs.Var(&statuses, "status", "")
	fs.Var(&states, "match-state", "")
	fs.Var((*multi)(&f.CategoryIDs), "category-id", "")
	fs.Var((*multi)(&f.LabelIDs), "label-id", "")
	fs.Var((*multi)(&f.Kinds), "kind", "")
	fs.Var((*multi)(&f.Readings), "reading", "")
	fs.Var((*multi)(&f.Origins), "origin", "")
	fs.StringVar(&f.From, "from", "", "")
	fs.StringVar(&f.To, "to", "", "")
	fs.BoolVar(&f.Oldest, "oldest", false, "")
	reported := boolFlag(fs, "reported")
	counted := boolFlag(fs, "counted")
	setApart := boolFlag(fs, "set-apart")
	fs.StringVar(&f.Currency, "currency", "", "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	var err error
	if f.Reported, err = reported(); err != nil {
		say(m.stderr, "transactions list: "+err.Error())
		return 2
	}
	if f.Counted, err = counted(); err != nil {
		say(m.stderr, "transactions list: "+err.Error())
		return 2
	}
	if f.SetApart, err = setApart(); err != nil {
		say(m.stderr, "transactions list: "+err.Error())
		return 2
	}
	f.AccountIDs, f.Statuses, f.MatchStates = accounts, statuses, states
	return runList(m, fs, nil, l, func(ctx context.Context, cl *ledgerclient.Client, o ledgerclient.ListOptions) (ledgerclient.Page[ledgerclient.BankTransaction], error) {
		f.ListOptions = o
		return cl.ListBankTransactions(ctx, f)
	}, []string{"ID", "DATE", "STATUS", "AMOUNT", "MATCH", "REPORTED", "TITLE", "CATEGORY", "COUNTERPARTY", "DESCRIPTION"}, func(t ledgerclient.BankTransaction) []any {
		return []any{t.ID, t.Date, t.BookingStatus, money(t.Amount), matchState(&t), t.Freshness.Reported, shownText(t.Presentation.Title), shownCategory(t.Presentation.Category), deref(t.Counterparty), deref(t.Description)}
	})
}

// matchState is the transaction's match state, or a note that the caller may
// not see it.
func matchState(t *ledgerclient.BankTransaction) string {
	if t.MatchesRedacted || t.MatchState == nil {
		return "hidden (needs commitments:read)"
	}
	return *t.MatchState
}

func transactionsGet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("transactions get")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		t, err := c.GetBankTransaction(ctx, id)
		if err != nil {
			return err
		}
		return m.emit(t, func(w io.Writer) {
			p := func(k string, v any) { _, _ = fmt.Fprintf(w, "%-14s %s\n", k+":", printable(fmt.Sprint(v))) }
			p("id", t.ID)
			p("date", t.Date)
			p("status", t.BookingStatus+" ("+t.ProviderStatus+")")
			p("amount", money(t.Amount))
			if t.InstructedAmount != nil {
				p("instructed", money(*t.InstructedAmount))
			}
			p("account", t.AccountID)
			p("connection", t.ConnectionID+" ("+t.Provenance.Provider+")")
			p("imported at", t.Provenance.ImportedAt)
			p("freshness", fmt.Sprintf("account %s; last seen %s; reported %t", t.Freshness.State, t.Freshness.LastSeenAt, t.Freshness.Reported))
			p("countable", t.Countable)
			p("match state", matchState(t))
			for _, mt := range t.Matches {
				p("match", mt.ID+" "+mt.State+" "+money(mt.Amount)+" for occurrence "+mt.OccurrenceID)
			}
			presentationText(w, &t.Presentation)
			if t.BankTextRedacted {
				p("bank text", "hidden (needs banking:read)")
			} else {
				p("counterparty", deref(t.Counterparty))
				p("description", deref(t.Description))
			}
		})
	})
}

// shownText is a shown value, or - when there is none or the caller may not
// see it.
func shownText(t *ledgerclient.ShownText) string {
	if t == nil {
		return "-"
	}
	return t.Value
}

func shownCategory(c *ledgerclient.ShownCategory) string {
	if c == nil {
		return "-"
	}
	return c.Name
}

// presentationText prints how a transaction is shown, each value with where
// it came from.
func presentationText(w io.Writer, p *ledgerclient.TransactionPresentation) {
	for _, d := range []struct {
		name string
		t    *ledgerclient.ShownText
	}{{"title", p.Title}, {"branch", p.Branch}, {"kind", p.Kind}} {
		if d.t != nil {
			kv(w, d.name, d.t.Value+" ("+originText(d.t.Origin, &d.t.Source, d.t.Inherited)+")")
		}
	}
	if m := p.Merchant; m != nil {
		kv(w, "merchant", m.Name+" ("+originText(m.Origin, &m.Source, false)+")")
	}
	if c := p.Category; c != nil {
		kv(w, "category", c.Name+" ("+originText(c.Origin, &c.Source, c.Inherited)+")")
	}
	for _, l := range p.Labels {
		kv(w, "label", l.Name+" ("+originText(l.Origin, &l.Source, l.Inherited)+")")
	}
	if f := p.FeeOf; f != nil {
		kv(w, "fee of", deref(f.ID)+" ("+originText(f.Origin, &f.Source, f.Inherited)+")")
	}
	for _, id := range p.Fees {
		kv(w, "fee", id)
	}
	kv(w, "assistant", p.Reading)
}

func (m *mgmt) presented(f func(context.Context, *ledgerclient.Client) (*ledgerclient.TransactionPresented, error)) int {
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		p, err := f(ctx, c)
		if err != nil {
			return err
		}
		return m.emit(p, func(w io.Writer) {
			kv(w, "transaction", p.TransactionID)
			presentationText(w, &p.Presentation)
		})
	})
}

func detailField(m *mgmt, fs *flag.FlagSet, field string) bool {
	switch field {
	case ledgerclient.DetailTitle, ledgerclient.DetailBranch, ledgerclient.DetailKind:
		return true
	}
	say(m.stderr, fs.Name()+": --field must be title, branch or kind")
	return false
}

func transactionsSet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("transactions set")
	var field, value string
	fs.StringVar(&field, "field", "", "")
	fs.StringVar(&value, "value", "", "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	if !detailField(m, fs, field) {
		return 2
	}
	if strings.TrimSpace(value) == "" {
		say(m.stderr, "transactions set: --value is required")
		return 2
	}
	return m.presented(func(ctx context.Context, c *ledgerclient.Client) (*ledgerclient.TransactionPresented, error) {
		return c.SetTransactionDetail(ctx, id, field, value)
	})
}

func transactionsReset(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("transactions reset")
	var field string
	fs.StringVar(&field, "field", "", "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	if !detailField(m, fs, field) {
		return 2
	}
	return m.presented(func(ctx context.Context, c *ledgerclient.Client) (*ledgerclient.TransactionPresented, error) {
		return c.ResetTransactionDetail(ctx, id, field)
	})
}

func transactionsFeeOf(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("transactions fee-of")
	var payment string
	var none, reset bool
	fs.StringVar(&payment, "payment", "", "")
	fs.BoolVar(&none, "none", false, "")
	fs.BoolVar(&reset, "reset", false, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	n := 0
	for _, b := range []bool{payment != "", none, reset} {
		if b {
			n++
		}
	}
	if n != 1 {
		say(m.stderr, "transactions fee-of: give exactly one of --payment ID, --none and --reset")
		return 2
	}
	return m.presented(func(ctx context.Context, c *ledgerclient.Client) (*ledgerclient.TransactionPresented, error) {
		if reset {
			return c.ResetTransactionFeeOf(ctx, id)
		}
		if none {
			return c.SetTransactionFeeOf(ctx, id, nil)
		}
		return c.SetTransactionFeeOf(ctx, id, &payment)
	})
}

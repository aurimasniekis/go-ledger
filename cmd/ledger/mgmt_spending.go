package main

import (
	"context"
	"flag"
	"fmt"
	"io"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// The spending commands read what was spent and what recurs, and keep budgets,
// contracts and proposed commitments (ADR-0124), through the Management API
// like every other management command.

func init() {
	mgmtVerbs["spending"] = map[string]verb{
		"show": {"show [--from YYYY-MM] [--to YYYY-MM] [--group-by category|label|merchant] [--account ID]... [--currency C] [--category ID|none] [--label ID|none] [--merchant ID|none]", spendingShow},
	}
	mgmtVerbs["recurring-costs"] = map[string]verb{
		"show": {"show [--group-by kind|category|label|bucket]", recurringShow},
	}
	mgmtVerbs["budgets"] = map[string]verb{
		"list":   {"list [--month YYYY-MM] [--limit N] [--cursor C]", budgetsList},
		"get":    {"get <id>", budgetsGet},
		"create": {"create --category ID | --label ID --amount A --currency C [--from-month YYYY-MM] [--notify=false]   (needs organisation:write)", budgetsCreate},
		"set":    {"set <id> --amount A --currency C | --end [--from-month YYYY-MM] [--notify=true|false] [--version N]", budgetsSet},
		"delete": {"delete <id> [--version N]   (removes its history too)", budgetsDelete},
	}
	mgmtVerbs["contracts"] = map[string]verb{
		"get":    {"get <commitment-id>", contractsGet},
		"set":    {"set <commitment-id> --kind lease|loan|installments|fixed_term --currency C [--signed-on D] [--paid-before-count N] [--total A] [--deposit A] [--final A] [--paid-before A] [--version N]   (replaces the whole contract)", contractsSet},
		"delete": {"delete <commitment-id> [--version N]", contractsDelete},
	}
	mgmtVerbs["proposals"] = map[string]verb{
		"list":    {"list [--state open|accepted|dismissed]... [--limit N] [--cursor C] [--all]", proposalsList},
		"accept":  {"accept <id> --commitment ID [--version N]   (create the commitment first)", proposalsDecide(true)},
		"dismiss": {"dismiss <id> [--version N]", proposalsDecide(false)},
	}
}

func spendingShow(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("spending show")
	var f ledgerclient.SpendingFilter
	var accounts multi
	fs.StringVar(&f.From, "from", "", "")
	fs.StringVar(&f.To, "to", "", "")
	fs.StringVar(&f.GroupBy, "group-by", "", "")
	fs.StringVar(&f.Currency, "currency", "", "")
	fs.Var(&accounts, "account", "")
	fs.StringVar(&f.CategoryID, "category", "", "")
	fs.StringVar(&f.LabelID, "label", "", "")
	fs.StringVar(&f.MerchantID, "merchant", "", "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	f.AccountIDs = accounts
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		s, err := c.GetSpending(ctx, f)
		if err != nil {
			return err
		}
		return m.emit(s, func(w io.Writer) {
			kv(w, "from", s.From, "to", s.To, "through", s.Through, "grouped by", s.GroupBy)
			tw := table(w, "CURRENCY", "LINE", "MONEY OUT", "MONEY BACK", "COUNT")
			for _, cur := range s.Currencies {
				line := func(name string, l ledgerclient.SpendingAmounts) {
					row(tw, cur.Currency, name, l.MoneyOut.Amount, l.MoneyBack.Amount, l.Count)
				}
				for _, l := range cur.Lines {
					for _, look := range []*ledgerclient.SpendingLook{l.Category, l.Label, l.Merchant} {
						if look != nil {
							line(look.Name, l.SpendingAmounts)
						}
					}
				}
				line("(none)", cur.Uncategorised.SpendingAmounts)
				for _, l := range cur.SetApart {
					line("("+l.Kind+")", l.SpendingAmounts)
				}
				line("TOTAL", cur.SpendingAmounts)
				if o := cur.OwnTransfersLeftOut; o.Count > 0 {
					row(tw, cur.Currency, "(own transfers, left out)", o.MoneyOut.Amount, o.MoneyBack.Amount, o.Count)
					if a := o.ByAssistant; a.Count > 0 {
						row(tw, cur.Currency, "(of them by the assistant)", a.MoneyOut.Amount, a.MoneyBack.Amount, a.Count)
					}
				}
			}
			_ = tw.Flush()
			if s.Overlapping {
				_, _ = fmt.Fprintln(w, "Labels overlap, so their lines do not add up to the total.")
			}
			_, _ = fmt.Fprintln(w, printable(s.Notice))
		})
	})
}

func recurringShow(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("recurring-costs show")
	var groupBy string
	fs.StringVar(&groupBy, "group-by", "", "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		r, err := c.GetRecurringCosts(ctx, groupBy)
		if err != nil {
			return err
		}
		return m.emit(r, func(w io.Writer) {
			kv(w, "from", r.From, "to", r.To, "grouped by", r.GroupBy)
			tw := table(w, "CURRENCY", "GROUP", "COMMITMENT", "TWELVE MONTHS", "NEXT", "ENDS")
			for _, cur := range r.Currencies {
				for _, g := range cur.Groups {
					name := deref(g.Key)
					if g.Group != nil {
						name = g.Group.Name
					}
					for _, x := range g.Costs {
						row(tw, cur.Currency, name, x.Name, x.Year.Amount, deref(x.NextDate), deref(x.EndDate))
					}
				}
				row(tw, cur.Currency, "TOTAL", "average month "+cur.AverageMonth.Amount, cur.Year.Amount, "", "")
			}
			_ = tw.Flush()
			_, _ = fmt.Fprintln(w, printable(r.Notice))
		})
	})
}

func budgetTarget(b ledgerclient.Budget) string {
	if b.Category != nil {
		return "category " + b.Category.Name
	}
	if b.Label != nil {
		return "label " + b.Label.Name
	}
	return "-"
}

func budgetColumns(b ledgerclient.Budget) []any {
	amount, used, left, state := "-", "-", "-", "-"
	if b.Amount != nil {
		amount = money(*b.Amount)
	}
	if s := b.Standing; s != nil {
		used, left, state = s.Used.Amount, s.Left.Amount, s.State
	}
	return []any{b.ID, budgetTarget(b), b.Month, amount, used, left, state, b.Version}
}

var budgetHeaders = []string{"ID", "FOR", "MONTH", "AMOUNT", "USED", "LEFT", "STATE", "VERSION"}

func budgetText(w io.Writer, b *ledgerclient.Budget) {
	tw := table(w, budgetHeaders...)
	row(tw, budgetColumns(*b)...)
	_ = tw.Flush()
}

func budgetsList(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("budgets list")
	var month string
	var o ledgerclient.ListOptions
	fs.StringVar(&month, "month", "", "")
	fs.IntVar(&o.Limit, "limit", 0, "")
	fs.StringVar(&o.Cursor, "cursor", "", "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		p, err := c.ListBudgets(ctx, month, o)
		if err != nil {
			return err
		}
		return m.emit(p, func(w io.Writer) {
			tw := table(w, budgetHeaders...)
			for _, b := range p.Items {
				row(tw, budgetColumns(b)...)
			}
			_ = tw.Flush()
			if len(p.Items) == 0 {
				_, _ = fmt.Fprintln(w, "(none)")
			}
			moreHint(w, p.NextCursor)
			_, _ = fmt.Fprintln(w, printable(p.Notice))
		})
	})
}

func budgetsGet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("budgets get")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		b, err := c.GetBudget(ctx, id)
		if err != nil {
			return err
		}
		return m.emit(b, func(w io.Writer) { budgetText(w, b) })
	})
}

func budgetsCreate(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("budgets create")
	var n ledgerclient.NewBudget
	fs.StringVar(&n.CategoryID, "category", "", "")
	fs.StringVar(&n.LabelID, "label", "", "")
	fs.StringVar(&n.Amount.Amount, "amount", "", "")
	fs.StringVar(&n.Amount.Currency, "currency", "", "")
	fs.StringVar(&n.FromMonth, "from-month", "", "")
	notify := fs.Bool("notify", true, "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		if !*notify {
			n.Notify = notify
		}
		b, err := c.CreateBudget(ctx, n)
		if err != nil {
			return err
		}
		return m.emit(b, func(w io.Writer) { budgetText(w, b) })
	})
}

func budgetsSet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("budgets set")
	var ch ledgerclient.BudgetChange
	var amount ledgerclient.Money
	var end bool
	var version int64
	fs.StringVar(&amount.Amount, "amount", "", "")
	fs.StringVar(&amount.Currency, "currency", "", "")
	fs.BoolVar(&end, "end", false, "")
	fs.StringVar(&ch.FromMonth, "from-month", "", "")
	fs.Int64Var(&version, "version", 0, "")
	notify := fs.Bool("notify", true, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	fs.Visit(func(f *flag.Flag) {
		if f.Name == "notify" {
			ch.Notify = notify
		}
	})
	if end == (amount.Amount != "") {
		say(m.stderr, "budgets set: give either --amount with --currency, or --end")
		return 2
	}
	if !end {
		ch.Amount = &amount
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v, err := m.resolveVersion(version, func() (int64, error) {
			b, err := c.GetBudget(ctx, id)
			if err != nil {
				return 0, err
			}
			return b.Version, nil
		})
		if err != nil {
			return err
		}
		b, err := c.UpdateBudget(ctx, id, v, ch)
		if err != nil {
			return err
		}
		return m.emit(b, func(w io.Writer) { budgetText(w, b) })
	})
}

func budgetsDelete(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("budgets delete")
	var version int64
	fs.Int64Var(&version, "version", 0, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v, err := m.resolveVersion(version, func() (int64, error) {
			b, err := c.GetBudget(ctx, id)
			if err != nil {
				return 0, err
			}
			return b.Version, nil
		})
		if err != nil {
			return err
		}
		if err := c.DeleteBudget(ctx, id, v); err != nil {
			return err
		}
		return m.emit(map[string]string{"deleted": id}, func(w io.Writer) { _, _ = fmt.Fprintln(w, "removed budget "+id) })
	})
}

func contractText(w io.Writer, k *ledgerclient.CommitmentContract) {
	kv(w, "commitment", k.CommitmentID, "kind", k.Kind, "signed", deref(k.SignedOn), "version", fmt.Sprint(k.Version))
	f := k.Figures
	if f == nil {
		_, _ = fmt.Fprintln(w, "The commitment has no end date, so nothing can be worked out.")
		return
	}
	total := "-"
	if f.CalculatedTotal != nil {
		total = money(*f.CalculatedTotal)
	}
	kv(w, "paid", money(f.Paid), "left", money(f.Left), "calculated total", total,
		"payments", fmt.Sprintf("%d of %d paid", f.PaidCount, f.Count), "time left", fmt.Sprintf("%d months %d days", f.MonthsLeft, f.DaysLeft))
	if f.Difference != nil && f.Difference.Amount != "" {
		kv(w, "entered total less calculated", money(*f.Difference))
	}
}

func contractsGet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("contracts get")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		k, err := c.GetCommitmentContract(ctx, id)
		if err != nil {
			return err
		}
		return m.emit(k, func(w io.Writer) { contractText(w, k) })
	})
}

func contractsSet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("contracts set")
	var in ledgerclient.CommitmentContractInput
	var currency, signed, total, deposit, final, before string
	var count int
	var version int64
	fs.StringVar(&in.Kind, "kind", "", "")
	fs.StringVar(&currency, "currency", "", "")
	fs.StringVar(&signed, "signed-on", "", "")
	fs.IntVar(&count, "paid-before-count", 0, "")
	fs.StringVar(&total, "total", "", "")
	fs.StringVar(&deposit, "deposit", "", "")
	fs.StringVar(&final, "final", "", "")
	fs.StringVar(&before, "paid-before", "", "")
	fs.Int64Var(&version, "version", 0, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	amount := func(a string) *ledgerclient.Money {
		if a == "" {
			return nil
		}
		return &ledgerclient.Money{Amount: a, Currency: currency}
	}
	in.Total, in.Deposit, in.Final, in.PaidBefore = amount(total), amount(deposit), amount(final), amount(before)
	if signed != "" {
		in.SignedOn = &signed
	}
	if count != 0 {
		in.PaidBeforeCount = &count
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v := version
		if v == 0 {
			cur, err := c.GetCommitmentContract(ctx, id)
			switch {
			case err == nil:
				if v, err = m.resolveVersion(0, func() (int64, error) { return cur.Version, nil }); err != nil {
					return err
				}
			case !ledgerclient.IsNotFound(err):
				return err
			}
		}
		k, err := c.SetCommitmentContract(ctx, id, v, in)
		if err != nil {
			return err
		}
		return m.emit(k, func(w io.Writer) { contractText(w, k) })
	})
}

func contractsDelete(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("contracts delete")
	var version int64
	fs.Int64Var(&version, "version", 0, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v, err := m.resolveVersion(version, func() (int64, error) {
			k, err := c.GetCommitmentContract(ctx, id)
			if err != nil {
				return 0, err
			}
			return k.Version, nil
		})
		if err != nil {
			return err
		}
		if err := c.DeleteCommitmentContract(ctx, id, v); err != nil {
			return err
		}
		return m.emit(map[string]string{"deleted": id}, func(w io.Writer) { _, _ = fmt.Fprintln(w, "removed the contract of "+id) })
	})
}

func proposalsList(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("proposals list")
	var states multi
	fs.Var(&states, "state", "")
	l := addListFlags(fs)
	return runList(m, fs, args, l, func(ctx context.Context, cl *ledgerclient.Client, o ledgerclient.ListOptions) (ledgerclient.Page[ledgerclient.CommitmentProposal], error) {
		return cl.ListCommitmentProposals(ctx, ledgerclient.CommitmentProposalFilter{ListOptions: o, State: states})
	}, []string{"ID", "NAME", "AMOUNT", "EVERY", "LOOKS LIKE", "PAYMENTS", "STATE", "VERSION"}, func(p ledgerclient.CommitmentProposal) []any {
		return []any{p.ID, p.Name, money(p.Amount), fmt.Sprintf("%d months", p.EveryMonths), p.LooksLike, len(p.Payments), p.State, p.Version}
	})
}

func proposalsDecide(accept bool) func(*mgmt, context.Context, []string) int {
	return func(m *mgmt, _ context.Context, args []string) int {
		name := "proposals dismiss"
		if accept {
			name = "proposals accept"
		}
		fs := m.flags(name)
		var commitment string
		var version int64
		if accept {
			fs.StringVar(&commitment, "commitment", "", "")
		}
		fs.Int64Var(&version, "version", 0, "")
		id, rc := m.parse(fs, args, true)
		if rc != 0 {
			return max(rc, 0)
		}
		if accept && commitment == "" {
			say(m.stderr, name+": --commitment is required")
			return 2
		}
		// There is no read of one proposal: an open one is at version 1
		// until new payments join it.
		if version == 0 {
			version = 1
		}
		return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
			var p *ledgerclient.CommitmentProposal
			var err error
			if accept {
				p, err = c.AcceptCommitmentProposal(ctx, id, version, commitment)
			} else {
				p, err = c.DismissCommitmentProposal(ctx, id, version)
			}
			if err != nil {
				return err
			}
			return m.emit(p, func(w io.Writer) { kv(w, "id", p.ID, "name", p.Name, "state", p.State) })
		})
	}
}

package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"strconv"
	"strings"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// A salary paid in parts is changed and deleted as one (ADR-0126 point 10).

const splitPartHelp = "--part is SHARE,day=D|last[,weekend=same|before|after][,id=INCOME] where SHARE is amount:A, percent:P or rest; give 2 to 4, rest last"

const splitFieldFlags = "[--name N] [--amount WHOLE] [--currency C] [--amount-kind exact|about] [--account ID] [--start-date D] [--end-date D] [--payer-key K] [--starts-stretch=true|false] [--notes T]"

func init() {
	mgmtVerbs["income-splits"] = map[string]verb{
		"list":    {"list [--limit N] [--cursor C] [--all]   (salaries paid in parts)", splitsList},
		"get":     {"get <id>", splitsGet},
		"create":  {"create --name N --amount WHOLE --currency C --start-date D --part P --part P " + splitFieldFlags + "   (" + splitPartHelp + ")", splitsCreate},
		"set":     {"set <id> [--version N] [--part P]... " + splitFieldFlags + " [--clear-account] [--clear-end-date] [--clear-payer-key] [--clear-notes]   (parts given replace all parts)", splitsSet},
		"delete":  {"delete <id> [--version N]   (with all its parts; ending it with set --end-date keeps the past)", splitsDelete},
		"amounts": {"amounts --amount WHOLE --currency C --part SHARE --part SHARE   (what each part comes to; stores nothing)", splitsAmounts},
	}
}

type partValues []string

func (p *partValues) String() string     { return strings.Join(*p, " ") }
func (p *partValues) Set(v string) error { *p = append(*p, v); return nil }

// parts reads the --part values; currency is that of the amounts. Without
// schedules only the shares are read.
func (p partValues) parts(currency string, schedules bool) ([]ledgerclient.IncomeSplitPartInput, error) {
	out := make([]ledgerclient.IncomeSplitPartInput, len(p))
	for i, v := range p {
		x := &out[i]
		day, weekend := "", "same"
		for n, piece := range strings.Split(v, ",") {
			if n == 0 {
				share, value, _ := strings.Cut(piece, ":")
				x.Share = share
				switch {
				case share == "amount" && value != "":
					x.Amount = &ledgerclient.Money{Amount: value, Currency: currency}
				case share == "percent" && value != "":
					x.Percent = &value
				case share == "rest" && value == "":
				default:
					return nil, fmt.Errorf("--part %q: start with amount:A, percent:P or rest", v)
				}
				continue
			}
			key, value, _ := strings.Cut(piece, "=")
			switch {
			case key == "day" && schedules:
				day = value
			case key == "weekend" && schedules:
				weekend = value
			case key == "id" && schedules:
				x.IncomeID = &value
			default:
				return nil, fmt.Errorf("--part %q: unknown %q", v, key)
			}
		}
		if !schedules {
			continue
		}
		x.Schedule = ledgerclient.IncomeSchedule{Kind: "last_working_day", Every: 1, Weekend: weekend}
		if day != "last" {
			d, err := strconv.Atoi(day)
			if err != nil {
				return nil, fmt.Errorf("--part %q: give day=1..31 or day=last", v)
			}
			x.Schedule.Kind, x.Schedule.Day = "day_of_month", &d
		}
	}
	return out, nil
}

func splitPartsText(s ledgerclient.IncomeSplit) string {
	out := make([]string, len(s.Parts))
	for i, p := range s.Parts {
		out[i] = money(p.Amount)
	}
	return strings.Join(out, " + ")
}

var splitHeaders = []string{"ID", "NAME", "WHOLE", "PARTS", "NEXT", "VERSION"}

func splitColumns(s ledgerclient.IncomeSplit) []any {
	next := "-"
	if s.Next != nil {
		next = s.Next.Expected
	}
	return []any{s.ID, s.Name, money(s.Amount), splitPartsText(s), next, s.Version}
}

func splitText(w io.Writer, s *ledgerclient.IncomeSplit) {
	account := deref(s.AccountID)
	if s.Account != nil {
		account = s.Account.Name + " (" + s.Account.Institution + ")"
	}
	kv(w, "id", s.ID, "name", s.Name, "whole", money(s.Amount)+" ("+s.AmountKind+")", "account", account,
		"start", s.StartDate, "end", deref(s.EndDate), "payer", deref(s.PayerName), "stretch", fmt.Sprint(s.StartsStretch),
		"notes", deref(s.Notes), "version", fmt.Sprint(s.Version))
	tw := table(w, "INCOME", "SHARE", "AMOUNT", "SCHEDULE", "NEXT")
	for _, p := range s.Parts {
		share, next := p.Share, "-"
		if p.Percent != nil {
			share = *p.Percent + " %"
		}
		if p.Next != nil {
			next = p.Next.Expected
		}
		row(tw, p.IncomeID, share, money(p.Amount), incomeScheduleText(p.Schedule), next)
	}
	_ = tw.Flush()
}

func splitsList(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("income-splits list")
	l := addListFlags(fs)
	return runList(m, fs, args, l, func(ctx context.Context, cl *ledgerclient.Client, o ledgerclient.ListOptions) (ledgerclient.Page[ledgerclient.IncomeSplit], error) {
		return cl.ListExpectedIncomeSplits(ctx, o)
	}, splitHeaders, splitColumns)
}

func splitsGet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("income-splits get")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		s, err := c.GetExpectedIncomeSplit(ctx, id)
		if err != nil {
			return err
		}
		return m.emit(s, func(w io.Writer) { splitText(w, s) })
	})
}

// splitFlags are those of an income that hold for every part, and the parts.
type splitFlags struct {
	*incomeFlags
	parts partValues
}

// addSplitFlags leaves out what a part has for itself.
func addSplitFlags(fs *flag.FlagSet) *splitFlags {
	f := &splitFlags{incomeFlags: &incomeFlags{}}
	fs.StringVar(&f.name, "name", "", "")
	fs.StringVar(&f.amount, "amount", "", "")
	fs.StringVar(&f.currency, "currency", "", "")
	fs.StringVar(&f.kind, "amount-kind", "exact", "")
	fs.StringVar(&f.account, "account", "", "")
	fs.StringVar(&f.start, "start-date", "", "")
	fs.StringVar(&f.end, "end-date", "", "")
	fs.StringVar(&f.payer, "payer-key", "", "")
	fs.BoolVar(&f.stretch, "starts-stretch", true, "")
	fs.StringVar(&f.notes, "notes", "", "")
	fs.Var(&f.parts, "part", "")
	return f
}

func splitsCreate(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("income-splits create")
	f := addSplitFlags(fs)
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	parts, err := f.parts.parts(f.currency, true)
	if err != nil {
		say(m.stderr, "income-splits create: "+err.Error())
		return 2
	}
	in := ledgerclient.NewIncomeSplit{IncomeSplitTerms: ledgerclient.IncomeSplitTerms{Name: f.name, Amount: ledgerclient.Money{Amount: f.amount, Currency: f.currency},
		AmountKind: f.kind, AccountID: optional(f.account), StartDate: f.start, EndDate: optional(f.end), PayerKey: optional(f.payer),
		StartsStretch: f.stretch, Notes: optional(f.notes)}, Parts: parts}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		s, err := c.CreateExpectedIncomeSplit(ctx, in)
		if err != nil {
			return err
		}
		return m.emit(s, func(w io.Writer) { splitText(w, s) })
	})
}

func splitsSet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("income-splits set")
	f := addSplitFlags(fs)
	var version int64
	var clrAccount, clrEnd, clrPayer, clrNotes bool
	fs.Int64Var(&version, "version", 0, "")
	fs.BoolVar(&clrAccount, "clear-account", false, "")
	fs.BoolVar(&clrEnd, "clear-end-date", false, "")
	fs.BoolVar(&clrPayer, "clear-payer-key", false, "")
	fs.BoolVar(&clrNotes, "clear-notes", false, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	seen := visited(fs)
	for flagName, clr := range map[string]bool{"account": clrAccount, "end-date": clrEnd, "payer-key": clrPayer, "notes": clrNotes} {
		if seen[flagName] && clr {
			say(m.stderr, fmt.Sprintf("income-splits set: --%s and --clear-%s cannot be combined", flagName, flagName))
			return 2
		}
	}
	patch := ledgerclient.MergePatch{}
	for flagName, v := range map[string]struct {
		key   string
		value any
	}{
		"name": {"name", f.name}, "amount-kind": {"amount_kind", f.kind}, "account": {"account_id", f.account},
		"start-date": {"start_date", f.start}, "end-date": {"end_date", f.end}, "payer-key": {"payer_key", f.payer},
		"starts-stretch": {"starts_stretch", f.stretch}, "notes": {"notes", f.notes},
	} {
		if seen[flagName] {
			patch[v.key] = v.value
		}
	}
	for key, clr := range map[string]bool{"account_id": clrAccount, "end_date": clrEnd, "payer_key": clrPayer, "notes": clrNotes} {
		if clr {
			patch[key] = nil
		}
	}
	whole := seen["amount"] || seen["currency"]
	if len(patch) == 0 && !whole && len(f.parts) == 0 {
		say(m.stderr, "income-splits set: nothing to change")
		return 2
	}
	if _, err := f.parts.parts(f.currency, true); err != nil {
		say(m.stderr, "income-splits set: "+err.Error())
		return 2
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		var cur *ledgerclient.IncomeSplit
		read := func() (*ledgerclient.IncomeSplit, error) {
			var err error
			if cur == nil {
				cur, err = c.GetExpectedIncomeSplit(ctx, id)
			}
			return cur, err
		}
		v, err := m.resolveVersion(version, func() (int64, error) {
			s, err := read()
			if err != nil {
				return 0, err
			}
			return s.Version, nil
		})
		if err != nil {
			return err
		}
		amount := ledgerclient.Money{Amount: f.amount, Currency: f.currency}
		if (whole && (!seen["amount"] || !seen["currency"])) || (len(f.parts) > 0 && !seen["currency"]) {
			s, err := read()
			if err != nil {
				return err
			}
			if !seen["amount"] {
				amount.Amount = s.Amount.Amount
			}
			if !seen["currency"] {
				amount.Currency = s.Amount.Currency
			}
		}
		if whole {
			patch["amount"] = amount
		}
		if len(f.parts) > 0 {
			parts, err := f.parts.parts(amount.Currency, true)
			if err != nil {
				return err
			}
			patch["parts"] = parts
		}
		s, err := c.UpdateExpectedIncomeSplit(ctx, id, v, patch)
		if err != nil {
			return err
		}
		return m.emit(s, func(w io.Writer) { splitText(w, s) })
	})
}

func splitsDelete(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("income-splits delete")
	var version int64
	fs.Int64Var(&version, "version", 0, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v, err := m.resolveVersion(version, func() (int64, error) {
			s, err := c.GetExpectedIncomeSplit(ctx, id)
			if err != nil {
				return 0, err
			}
			return s.Version, nil
		})
		if err != nil {
			return err
		}
		if err := c.DeleteExpectedIncomeSplit(ctx, id, v); err != nil {
			return err
		}
		return m.emit(map[string]string{"deleted": id}, func(w io.Writer) { _, _ = fmt.Fprintln(w, "removed the split salary "+id) })
	})
}

func splitsAmounts(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("income-splits amounts")
	var amount, currency string
	var values partValues
	fs.StringVar(&amount, "amount", "", "")
	fs.StringVar(&currency, "currency", "", "")
	fs.Var(&values, "part", "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	parts, err := values.parts(currency, false)
	if err != nil {
		say(m.stderr, "income-splits amounts: "+err.Error())
		return 2
	}
	in := ledgerclient.IncomeSplitCalculation{Amount: ledgerclient.Money{Amount: amount, Currency: currency}}
	for _, p := range parts {
		in.Parts = append(in.Parts, p.IncomeSplitShare)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		a, err := c.CalculateExpectedIncomeSplit(ctx, in)
		if err != nil {
			return err
		}
		return m.emit(a, func(w io.Writer) {
			for _, x := range a.Amounts {
				_, _ = fmt.Fprintln(w, money(x))
			}
		})
	})
}

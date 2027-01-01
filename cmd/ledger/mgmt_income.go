package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// The income commands keep expected income, answer what arrived, and read the
// estimate and what is behind the outlook (ADR-0126, ADR-0127), through the
// Management API like every other management command.

const incomeFieldFlags = "[--name N] [--amount A] [--currency C] [--amount-kind exact|about] [--account ID] [--schedule day_of_month|last_working_day|every_weeks] [--every N] [--day D] [--weekend same|before|after] [--start-date D] [--end-date D] [--payer-key K] [--starts-stretch=true|false] [--notes T]"

func init() {
	mgmtVerbs["incomes"] = map[string]verb{
		"list":   {"list [--limit N] [--cursor C] [--all]", incomesList},
		"get":    {"get <id>", incomesGet},
		"create": {"create --name N --amount A --currency C --schedule S --start-date D " + incomeFieldFlags, incomesCreate},
		"set":    {"set <id> [--version N] " + incomeFieldFlags + " [--clear-account] [--clear-end-date] [--clear-payer-key] [--clear-notes]", incomesSet},
		"delete": {"delete <id> [--version N]   (ending it with set --end-date keeps the past)", incomesDelete},
		"days":   {"days [--from D] [--to D] [--income ID]   (what is expected and what arrived)", incomesDays},
		"decide": {"decide <id> <scheduled-date> --decision complete|skipped | --clear [--version N]   (--version is the day's)", incomesDecide},
		"link":   {"link <id> <scheduled-date> <transaction-id> [--reject] [--version N]   (say that a payment is, or is not, this income)", incomesLink},
		"unlink": {"unlink <id> <scheduled-date> <transaction-id> [--version N]   (take that answer back)", incomesUnlink},
		"offers": {"offers [--dismiss KEY | --restore KEY]   (regular payments that could be an income; needs banking:read to list)", incomesOffers},
	}
	mgmtVerbs["outlook"] = map[string]verb{
		"items": {"items [--through YYYY-MM] [--currency C] [--state overdue|upcoming] [--bucket ID]", outlookItems},
	}
	mgmtVerbs["commitments"]["paid-from"] = verb{"paid-from <id> [--income ID --pick on_or_before|after | --clear]   (the salary it is paid from every time)", commitmentsPaidFrom}
	mgmtVerbs["occurrences"]["paid-from"] = verb{"paid-from <id> --income ID --day SCHEDULED-DATE | --by-date | --clear   (the salary this one is paid from)", occurrencesPaidFrom}
}

// incomeFlags are the fields of an expected income as flags.
type incomeFlags struct {
	name, amount, currency, kind, account, schedule, weekend, start, end, payer, notes string
	every, day                                                                         int
	stretch                                                                            bool
}

func addIncomeFlags(fs *flag.FlagSet) *incomeFlags {
	f := &incomeFlags{}
	fs.StringVar(&f.name, "name", "", "")
	fs.StringVar(&f.amount, "amount", "", "")
	fs.StringVar(&f.currency, "currency", "", "")
	fs.StringVar(&f.kind, "amount-kind", "exact", "")
	fs.StringVar(&f.account, "account", "", "")
	fs.StringVar(&f.schedule, "schedule", "", "")
	fs.IntVar(&f.every, "every", 1, "")
	fs.IntVar(&f.day, "day", 0, "")
	fs.StringVar(&f.weekend, "weekend", "same", "")
	fs.StringVar(&f.start, "start-date", "", "")
	fs.StringVar(&f.end, "end-date", "", "")
	fs.StringVar(&f.payer, "payer-key", "", "")
	fs.BoolVar(&f.stretch, "starts-stretch", true, "")
	fs.StringVar(&f.notes, "notes", "", "")
	return f
}

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func incomeScheduleText(s ledgerclient.IncomeSchedule) string {
	var out string
	switch s.Kind {
	case "day_of_month":
		day := 0
		if s.Day != nil {
			day = *s.Day
		}
		out = fmt.Sprintf("every %d month(s) on day %d", s.Every, day)
	case "last_working_day":
		out = fmt.Sprintf("every %d month(s) on the last working day", s.Every)
	case "every_weeks":
		out = fmt.Sprintf("every %d week(s)", s.Every)
	default:
		out = s.Kind
	}
	switch s.Weekend {
	case "before":
		out += ", a weekend day moves before"
	case "after":
		out += ", a weekend day moves after"
	}
	return out
}

var incomeHeaders = []string{"ID", "NAME", "AMOUNT", "KIND", "SCHEDULE", "NEXT", "VERSION"}

func incomeColumns(i ledgerclient.ExpectedIncome) []any {
	next := "-"
	if i.Next != nil {
		next = i.Next.Expected
	}
	return []any{i.ID, i.Name, money(i.Amount), i.AmountKind, incomeScheduleText(i.Schedule), next, i.Version}
}

func incomeText(w io.Writer, i *ledgerclient.ExpectedIncome) {
	account := deref(i.AccountID)
	if i.Account != nil {
		account = i.Account.Name + " (" + i.Account.Institution + ")"
	}
	next := "-"
	if i.Next != nil {
		next = i.Next.Expected
	}
	kv(w, "id", i.ID, "name", i.Name, "amount", money(i.Amount)+" ("+i.AmountKind+")", "account", account,
		"schedule", incomeScheduleText(i.Schedule), "start", i.StartDate, "end", deref(i.EndDate), "next", next,
		"payer", deref(i.PayerName), "stretch", fmt.Sprint(i.StartsStretch), "notes", deref(i.Notes), "version", fmt.Sprint(i.Version))
	if i.Split != nil {
		kv(w, "part of split salary", i.Split.ID)
	}
}

func incomesList(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("incomes list")
	l := addListFlags(fs)
	return runList(m, fs, args, l, func(ctx context.Context, cl *ledgerclient.Client, o ledgerclient.ListOptions) (ledgerclient.Page[ledgerclient.ExpectedIncome], error) {
		return cl.ListExpectedIncomes(ctx, o)
	}, incomeHeaders, incomeColumns)
}

func incomesGet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("incomes get")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		i, err := c.GetExpectedIncome(ctx, id)
		if err != nil {
			return err
		}
		return m.emit(i, func(w io.Writer) { incomeText(w, i) })
	})
}

func incomesCreate(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("incomes create")
	f := addIncomeFlags(fs)
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	in := ledgerclient.IncomeFields{Name: f.name, Amount: ledgerclient.Money{Amount: f.amount, Currency: f.currency}, AmountKind: f.kind,
		AccountID: optional(f.account), Schedule: ledgerclient.IncomeSchedule{Kind: f.schedule, Every: f.every, Weekend: f.weekend},
		StartDate: f.start, EndDate: optional(f.end), PayerKey: optional(f.payer), StartsStretch: f.stretch, Notes: optional(f.notes)}
	if visited(fs)["day"] {
		in.Schedule.Day = &f.day
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		i, err := c.CreateExpectedIncome(ctx, in)
		if err != nil {
			return err
		}
		return m.emit(i, func(w io.Writer) { incomeText(w, i) })
	})
}

func incomesSet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("incomes set")
	f := addIncomeFlags(fs)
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
			say(m.stderr, fmt.Sprintf("incomes set: --%s and --clear-%s cannot be combined", flagName, flagName))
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
	money := seen["amount"] || seen["currency"]
	schedule := seen["schedule"] || seen["every"] || seen["day"] || seen["weekend"]
	if len(patch) == 0 && !money && !schedule {
		say(m.stderr, "incomes set: nothing to change")
		return 2
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		var cur *ledgerclient.ExpectedIncome
		read := func() (*ledgerclient.ExpectedIncome, error) {
			var err error
			if cur == nil {
				cur, err = c.GetExpectedIncome(ctx, id)
			}
			return cur, err
		}
		v, err := m.resolveVersion(version, func() (int64, error) {
			i, err := read()
			if err != nil {
				return 0, err
			}
			return i.Version, nil
		})
		if err != nil {
			return err
		}
		// The amount and the schedule are sent whole: what no flag names is
		// what stands now.
		if money {
			amount := ledgerclient.Money{Amount: f.amount, Currency: f.currency}
			if !seen["amount"] || !seen["currency"] {
				i, err := read()
				if err != nil {
					return err
				}
				if !seen["amount"] {
					amount.Amount = i.Amount.Amount
				}
				if !seen["currency"] {
					amount.Currency = i.Amount.Currency
				}
			}
			patch["amount"] = amount
		}
		if schedule {
			i, err := read()
			if err != nil {
				return err
			}
			s := i.Schedule
			if seen["schedule"] && f.schedule != s.Kind {
				// every counts months or weeks: it does not carry over from one
				// to the other.
				if (s.Kind == "every_weeks") != (f.schedule == "every_weeks") {
					s.Every = 1
				}
				s.Kind, s.Day = f.schedule, nil
			}
			if seen["every"] {
				s.Every = f.every
			}
			if seen["day"] {
				s.Day = &f.day
			}
			if seen["weekend"] {
				s.Weekend = f.weekend
			}
			patch["schedule"] = map[string]any{"kind": s.Kind, "every": s.Every, "day": s.Day, "weekend": s.Weekend}
		}
		i, err := c.UpdateExpectedIncome(ctx, id, v, patch)
		if err != nil {
			return err
		}
		return m.emit(i, func(w io.Writer) { incomeText(w, i) })
	})
}

func incomesDelete(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("incomes delete")
	var version int64
	fs.Int64Var(&version, "version", 0, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v, err := m.resolveVersion(version, func() (int64, error) {
			i, err := c.GetExpectedIncome(ctx, id)
			if err != nil {
				return 0, err
			}
			return i.Version, nil
		})
		if err != nil {
			return err
		}
		if err := c.DeleteExpectedIncome(ctx, id, v); err != nil {
			return err
		}
		return m.emit(map[string]string{"deleted": id}, func(w io.Writer) { _, _ = fmt.Fprintln(w, "removed expected income "+id) })
	})
}

func incomeDayTable(w io.Writer, days []ledgerclient.IncomeDay) {
	tw := table(w, "INCOME", "NAME", "SCHEDULED", "EXPECTED", "AMOUNT", "STATE", "ARRIVED", "REMAINING", "QUESTIONS", "VERSION")
	for _, d := range days {
		row(tw, d.IncomeID, d.Name, d.Scheduled, d.Expected, money(d.Amount), d.State, d.Arrived.Amount, d.Remaining.Amount, len(d.Questions), d.Version)
	}
	_ = tw.Flush()
	if len(days) == 0 {
		_, _ = fmt.Fprintln(w, "(none)")
	}
}

// incomeDayText is one day with its payments and its open questions.
func incomeDayText(w io.Writer, d *ledgerclient.IncomeDay) {
	incomeDayTable(w, []ledgerclient.IncomeDay{*d})
	for _, a := range d.Arrivals {
		_, _ = fmt.Fprintf(w, "%s: %s %s on %s %s\n", a.State, printable(deref(a.TransactionID)), money(a.Amount), a.Date, printable(deref(a.Text)))
	}
	for _, q := range d.Questions {
		_, _ = fmt.Fprintf(w, "question: %s %s on %s %s\n", q.TransactionID, money(q.Amount), q.Date, printable(deref(q.Text)))
	}
}

func incomesDays(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("incomes days")
	var from, to, id string
	fs.StringVar(&from, "from", "", "")
	fs.StringVar(&to, "to", "", "")
	fs.StringVar(&id, "income", "", "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		d, err := c.ListExpectedIncomeDays(ctx, from, to, id)
		if err != nil {
			return err
		}
		return m.emit(d, func(w io.Writer) {
			kv(w, "from", d.From, "to", d.To, "as of", d.AsOf)
			incomeDayTable(w, d.Items)
			for _, x := range d.Items {
				for _, q := range x.Questions {
					_, _ = fmt.Fprintf(w, "question for %s %s: %s %s on %s %s\n", x.IncomeID, x.Scheduled, q.TransactionID, money(q.Amount), q.Date, printable(deref(q.Text)))
				}
			}
		})
	})
}

// parseArgs takes the named arguments before the flags.
func (m *mgmt) parseArgs(fs *flag.FlagSet, args []string, names ...string) ([]string, int) {
	if len(args) > 0 && (args[0] == "-h" || args[0] == "--help" || args[0] == "-help") {
		_, rc := m.parse(fs, args, false)
		return nil, rc
	}
	for i := range names {
		if len(args) <= i || strings.HasPrefix(args[i], "-") {
			say(m.stderr, fs.Name()+": give "+strings.Join(names, " ")+" before the flags")
			return nil, 2
		}
	}
	_, rc := m.parse(fs, args[len(names):], false)
	return args[:len(names)], rc
}

// incomeDayVersion is the version of a day: --version when given, else the
// day's own, which is 0 while nothing is stored for it.
func (m *mgmt) incomeDayVersion(ctx context.Context, c *ledgerclient.Client, ref ledgerclient.IncomeDayRef, explicit int64) (int64, error) {
	if explicit > 0 {
		return explicit, nil
	}
	// The range is of expected days, which a weekend moves by up to 2.
	on, err := time.Parse(time.DateOnly, ref.Scheduled)
	if err != nil {
		return 0, nil // the server says what is wrong with the date
	}
	days, err := c.ListExpectedIncomeDays(ctx, on.AddDate(0, 0, -3).Format(time.DateOnly), on.AddDate(0, 0, 3).Format(time.DateOnly), ref.IncomeID)
	if err != nil {
		return 0, err
	}
	for _, d := range days.Items {
		if d.Scheduled == ref.Scheduled && d.Version > 0 {
			say(m.stderr, fmt.Sprintf("ledger: using version %d, the current one (pass --version to pin it)", d.Version))
			return d.Version, nil
		}
	}
	return 0, nil
}

// dayCommand runs a write about one day and prints the day.
func (m *mgmt) dayCommand(ref ledgerclient.IncomeDayRef, version int64,
	write func(context.Context, *ledgerclient.Client, int64) (*ledgerclient.IncomeDay, error)) int {
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v, err := m.incomeDayVersion(ctx, c, ref, version)
		if err != nil {
			return err
		}
		d, err := write(ctx, c, v)
		if err != nil {
			return err
		}
		return m.emit(d, func(w io.Writer) { incomeDayText(w, d) })
	})
}

func incomesDecide(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("incomes decide")
	var decision string
	var clr bool
	var version int64
	fs.StringVar(&decision, "decision", "", "")
	fs.BoolVar(&clr, "clear", false, "")
	fs.Int64Var(&version, "version", 0, "")
	ids, rc := m.parseArgs(fs, args, "<id>", "<scheduled-date>")
	if rc != 0 {
		return max(rc, 0)
	}
	if clr == (decision != "") {
		say(m.stderr, "incomes decide: give either --decision or --clear")
		return 2
	}
	ref := ledgerclient.IncomeDayRef{IncomeID: ids[0], Scheduled: ids[1]}
	return m.dayCommand(ref, version, func(ctx context.Context, c *ledgerclient.Client, v int64) (*ledgerclient.IncomeDay, error) {
		if clr {
			return c.ClearExpectedIncomeDayDecision(ctx, ref, v)
		}
		return c.SetExpectedIncomeDayDecision(ctx, ref, v, decision)
	})
}

func incomesLink(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("incomes link")
	var reject bool
	var version int64
	fs.BoolVar(&reject, "reject", false, "")
	fs.Int64Var(&version, "version", 0, "")
	ids, rc := m.parseArgs(fs, args, "<id>", "<scheduled-date>", "<transaction-id>")
	if rc != 0 {
		return max(rc, 0)
	}
	state := ledgerclient.ArrivalConfirmed
	if reject {
		state = ledgerclient.ArrivalRejected
	}
	ref := ledgerclient.IncomeDayRef{IncomeID: ids[0], Scheduled: ids[1]}
	return m.dayCommand(ref, version, func(ctx context.Context, c *ledgerclient.Client, v int64) (*ledgerclient.IncomeDay, error) {
		return c.SetExpectedIncomeArrival(ctx, ref, v, ids[2], state)
	})
}

func incomesUnlink(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("incomes unlink")
	var version int64
	fs.Int64Var(&version, "version", 0, "")
	ids, rc := m.parseArgs(fs, args, "<id>", "<scheduled-date>", "<transaction-id>")
	if rc != 0 {
		return max(rc, 0)
	}
	ref := ledgerclient.IncomeDayRef{IncomeID: ids[0], Scheduled: ids[1]}
	return m.dayCommand(ref, version, func(ctx context.Context, c *ledgerclient.Client, v int64) (*ledgerclient.IncomeDay, error) {
		return c.ClearExpectedIncomeArrival(ctx, ref, v, ids[2])
	})
}

func incomesOffers(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("incomes offers")
	var dismiss, restore string
	fs.StringVar(&dismiss, "dismiss", "", "")
	fs.StringVar(&restore, "restore", "", "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	if dismiss != "" && restore != "" {
		say(m.stderr, "incomes offers: --dismiss and --restore cannot be combined")
		return 2
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		if key := dismiss + restore; key != "" {
			write, word := c.DismissExpectedIncomeOffer, "dismissed"
			if restore != "" {
				write, word = c.RestoreExpectedIncomeOffer, "restored"
			}
			if err := write(ctx, key); err != nil {
				return err
			}
			return m.emit(map[string]string{word: key}, func(w io.Writer) { _, _ = fmt.Fprintln(w, word+" the offer "+printable(key)) })
		}
		o, err := c.ListExpectedIncomeOffers(ctx)
		if err != nil {
			return err
		}
		return m.emit(o, func(w io.Writer) {
			tw := table(w, "KEY", "PAYER", "AMOUNT", "SCHEDULE", "NEXT", "PAYMENTS")
			for _, x := range o.Items {
				// An offer has one draft: of an income, or of a salary paid in
				// parts, which "income-splits create" takes.
				var amount, schedule string
				switch {
				case x.Draft != nil:
					amount, schedule = money(x.Draft.Amount)+" ("+x.Draft.AmountKind+")", incomeScheduleText(x.Draft.Schedule)
				case x.SplitDraft != nil:
					parts := make([]string, len(x.SplitDraft.Parts))
					for i, p := range x.SplitDraft.Parts {
						share := p.Share
						if p.Amount != nil {
							share = money(*p.Amount)
						}
						parts[i] = share + " " + incomeScheduleText(p.Schedule)
					}
					amount, schedule = money(x.SplitDraft.Amount)+" ("+x.SplitDraft.AmountKind+")", "in parts: "+strings.Join(parts, "; ")
				}
				row(tw, x.Key, x.PayerName, amount, schedule, x.NextDate, len(x.Payments))
			}
			_ = tw.Flush()
			if len(o.Items) == 0 {
				_, _ = fmt.Fprintln(w, "(none)")
			}
		})
	})
}

func amountOr(m *ledgerclient.Money) string {
	if m == nil {
		return "-"
	}
	return m.Amount
}

// aheadText is a booked-ahead sum of the estimate, one plain "-" without balances.
func aheadText(sign string, m *ledgerclient.Money, member string) string {
	if m == nil {
		return "-"
	}
	return sign + m.Amount + " (" + member + ")"
}

func pointText(p *ledgerclient.EstimatePoint) string {
	if p == nil {
		return "-"
	}
	s := money(p.Amount) + " on " + p.Date
	if p.About {
		s = "about " + s
	}
	return s
}

// estimateText prints each currency's sum: start + income - payments + booked
// ahead in - booked ahead out is the end.
func estimateText(w io.Writer, e *ledgerclient.Estimate) {
	kv(w, "as of", e.AsOf, "until", e.Until)
	if !e.BalancesShown {
		_, _ = fmt.Fprintln(w, "Balances need connections:read, so there is no start, end or lowest point.")
	}
	for _, c := range e.Currencies {
		_, _ = fmt.Fprintf(w, "\n%s\n", printable(c.Currency))
		s := c.Standing
		if s != nil {
			balance := s.Balance.Amount + " of " + s.BalanceFrom
			if s.BalanceTo != s.BalanceFrom {
				balance += " to " + s.BalanceTo
			}
			if s.Stale {
				balance += " (stale)"
			}
			kv(w, "balance", balance, "booked since", "+"+s.BookedIn.Amount+" -"+s.BookedOut.Amount,
				"paid by hand", s.RecordedPayments.Amount, "pending", s.PendingPayments.Amount, "start", s.Start.Amount)
		}
		kv(w, "income", "+"+c.Income.Amount, "payments", "-"+c.Payments.Amount,
			"ahead in", aheadText("+", c.AheadIn, "booked_ahead_in"), "ahead out", aheadText("-", c.AheadOut, "booked_ahead_out"))
		if s != nil {
			kv(w, "end", pointText(s.End), "lowest", pointText(s.Lowest))
			if s.PaymentsFirst != nil {
				kv(w, "if paid 1st", pointText(s.PaymentsFirst))
			}
		}
		tw := table(w, "FROM", "TO", "STARTS WITH", "IN", "OUT", "AHEAD IN", "AHEAD OUT", "AFTER PAYMENTS", "LOWEST", "IN THE BANK")
		for _, x := range c.Stretches {
			names := make([]string, len(x.StartsWith))
			for i, st := range x.StartsWith {
				names[i] = st.Name
			}
			row(tw, x.From, x.To, strings.Join(names, ", "), x.Income.Amount, x.Payments.Amount, amountOr(x.AheadIn), amountOr(x.AheadOut),
				amountOr(x.AfterPayments), pointText(x.Lowest), pointText(x.InBank))
		}
		_ = tw.Flush()
		for _, i := range c.Incomes {
			if i.NotCounted != nil {
				_, _ = fmt.Fprintf(w, "not counted: %s of %s, %s (%s)\n", printable(i.Name), i.Expected, money(i.Amount), printable(*i.NotCounted))
			}
		}
		if len(c.PlannedLater.Items) > 0 {
			_, _ = fmt.Fprintf(w, "planned after %s: %s\n", e.Until, money(c.PlannedLater.Total))
		}
	}
	if v := e.Converted; v != nil {
		_, _ = fmt.Fprintf(w, "\nall in %s: %s\n", printable(v.Currency), pointText(v.End))
		for _, x := range v.Excluded {
			_, _ = fmt.Fprintf(w, "left out: %s (%s)\n", printable(x.Currency), printable(x.Reason))
		}
	}
	_, _ = fmt.Fprintln(w, "\n"+printable(e.Notice))
}

func estimateShow(m *mgmt, args []string) int {
	fs := m.flags("estimate")
	var r ledgerclient.EstimateRequest
	fs.StringVar(&r.Until, "until", "", "")
	fs.StringVar(&r.Currency, "currency", "", "")
	fs.StringVar(&r.TryOccurrence, "try-occurrence", "", "")
	fs.StringVar(&r.TryCommitment, "try-commitment", "", "")
	fs.StringVar(&r.TryIncome, "try-income", "", "")
	fs.StringVar(&r.TryDay, "try-day", "", "")
	fs.StringVar(&r.TryPick, "try-pick", "", "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		e, err := c.GetEstimate(ctx, r)
		if err != nil {
			return err
		}
		return m.emit(e, func(w io.Writer) { estimateText(w, e) })
	})
}

func outlookItems(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("outlook items")
	var f ledgerclient.OutlookItemsFilter
	fs.StringVar(&f.Through, "through", "", "")
	fs.StringVar(&f.Currency, "currency", "", "")
	fs.StringVar(&f.State, "state", "", "")
	fs.StringVar(&f.Bucket, "bucket", "", "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		o, err := c.ListOutlookItems(ctx, f)
		if err != nil {
			return err
		}
		return m.emit(o, func(w io.Writer) {
			kv(w, "as of", o.AsOf, "through", o.Through)
			tw := table(w, "DUE", "NAME", "OUTSTANDING", "STATE", "PLANNED", "OCCURRENCE", "COMMITMENT")
			for _, x := range o.Items {
				row(tw, x.DueDate, x.Name, money(x.Outstanding), x.State, deref(x.PlannedDate), x.OccurrenceID, x.CommitmentID)
			}
			_ = tw.Flush()
			if len(o.Items) == 0 {
				_, _ = fmt.Fprintln(w, "(none)")
			}
			for _, t := range o.Totals {
				_, _ = fmt.Fprintf(w, "%s: %s in %d\n", printable(t.State), money(t.Amount), t.Count)
			}
		})
	})
}

func paidFromText(w io.Writer, p *ledgerclient.PaidFrom) {
	kv(w, "scope", p.Scope, "income", deref(p.IncomeID), "name", deref(p.IncomeName), "pick", deref(p.Pick), "day", deref(p.Scheduled))
}

func (m *mgmt) cleared(id string, clear func(context.Context, *ledgerclient.Client) error) int {
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		if err := clear(ctx, c); err != nil {
			return err
		}
		return m.emit(map[string]string{"cleared": id}, func(w io.Writer) { _, _ = fmt.Fprintln(w, "cleared the choice for "+printable(id)) })
	})
}

func commitmentsPaidFrom(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("commitments paid-from")
	var income, pick string
	var clr bool
	fs.StringVar(&income, "income", "", "")
	fs.StringVar(&pick, "pick", "", "")
	fs.BoolVar(&clr, "clear", false, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	if clr && (income != "" || pick != "") {
		say(m.stderr, "commitments paid-from: --clear cannot be combined with a choice")
		return 2
	}
	if clr {
		return m.cleared(id, func(ctx context.Context, c *ledgerclient.Client) error { return c.ClearCommitmentPaidFrom(ctx, id) })
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		var p *ledgerclient.PaidFrom
		var err error
		if income == "" && pick == "" {
			p, err = c.GetCommitmentPaidFrom(ctx, id)
		} else {
			p, err = c.SetCommitmentPaidFrom(ctx, id, income, pick)
		}
		if err != nil {
			return err
		}
		return m.emit(p, func(w io.Writer) { paidFromText(w, p) })
	})
}

func occurrencesPaidFrom(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("occurrences paid-from")
	var income, day string
	var byDate, clr bool
	fs.StringVar(&income, "income", "", "")
	fs.StringVar(&day, "day", "", "")
	fs.BoolVar(&byDate, "by-date", false, "")
	fs.BoolVar(&clr, "clear", false, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	chosen := 0
	for _, b := range []bool{income != "" || day != "", byDate, clr} {
		if b {
			chosen++
		}
	}
	if chosen != 1 {
		say(m.stderr, "occurrences paid-from: give one of --income with --day, --by-date or --clear")
		return 2
	}
	if clr {
		return m.cleared(id, func(ctx context.Context, c *ledgerclient.Client) error { return c.ClearOccurrencePaidFrom(ctx, id) })
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		var ref *ledgerclient.IncomeDayRef
		if !byDate {
			ref = &ledgerclient.IncomeDayRef{IncomeID: income, Scheduled: day}
		}
		p, err := c.SetOccurrencePaidFrom(ctx, id, ref)
		if err != nil {
			return err
		}
		return m.emit(p, func(w io.Writer) { paidFromText(w, p) })
	})
}

package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"strconv"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// The bank commands manage bank connections through the Management API (task
// B4f, ADR-0040). They need connections:read or connections:write, which are
// administrator grants. They never ask for or print bank credentials or
// consent codes: "connect" and "reconnect" print the bank's consent page,
// which the person opens in a browser, and the connection completes when the
// bank redirects to Ledger's callback page, not through the CLI.

func bankApplications(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank applications")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		apps, err := c.ListBankApplications(ctx)
		if err != nil {
			return err
		}
		if apps == nil {
			apps = []ledgerclient.BankApplication{}
		}
		return m.emit(map[string]any{"items": apps}, func(w io.Writer) {
			tw := table(w, "NAME", "ID", "SOURCE", "ENABLED", "MODE", "ENVIRONMENT", "ACCOUNT ACCESS", "KEY", "APPLY", "MAX CONSENT DAYS", "MAX HISTORY DAYS")
			for _, a := range apps {
				row(tw, a.Name, idText(a), a.Source, a.Enabled, a.Mode, a.Environment, a.AccountAccess, bankKeyText(a), applyText(a.ApplyState), zeroUnknown(a.Capabilities.MaxConsentValidityDays), zeroUnknown(a.Capabilities.MaxHistoryDays))
			}
			_ = tw.Flush()
			if len(apps) == 0 {
				_, _ = fmt.Fprintln(w, "(none)")
			}
		})
	})
}

// zeroUnknown shows 0 ("not known" in the API) as unknown, never as none.
func zeroUnknown(n int) string {
	if n == 0 {
		return "unknown"
	}
	return strconv.Itoa(n)
}

func bankInstitutions(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank institutions")
	var country string
	fs.StringVar(&country, "country", "", "")
	app, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	if country == "" {
		say(m.stderr, "bank institutions: --country is required (ISO 3166-1 alpha-2 in capitals, such as DE)")
		return 2
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		items, err := c.ListBankInstitutions(ctx, app, country)
		if err != nil {
			return err
		}
		if items == nil {
			items = []ledgerclient.BankInstitution{}
		}
		return m.emit(map[string]any{"items": items}, func(w io.Writer) {
			tw := table(w, "ID", "NAME", "COUNTRY", "MAX CONSENT DAYS")
			for _, i := range items {
				row(tw, i.ID, i.Name, i.Country, zeroUnknown(i.MaxConsentValidityDays))
			}
			_ = tw.Flush()
			if len(items) == 0 {
				_, _ = fmt.Fprintln(w, "(none)")
			}
		})
	})
}

func bankList(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank list")
	l := addListFlags(fs)
	return runList(m, fs, args, l, func(ctx context.Context, cl *ledgerclient.Client, o ledgerclient.ListOptions) (ledgerclient.Page[ledgerclient.BankConnection], error) {
		return cl.ListBankConnections(ctx, o)
	}, []string{"ID", "BANK", "APPLICATION", "STATUS", "FRESHNESS", "ACCOUNTS", "REFRESHING", "VERSION"}, func(b ledgerclient.BankConnection) []any {
		return []any{b.ID, b.Institution.Name, b.Application, b.Status, b.Freshness, len(b.Accounts), b.RefreshRunning, b.Version}
	})
}

func bankGet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank get")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		b, err := c.GetBankConnection(ctx, id)
		if err != nil {
			return err
		}
		return m.emit(b, func(w io.Writer) { bankConnectionText(w, b) })
	})
}

func bankConnect(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank connect")
	var in ledgerclient.NewBankConnection
	fs.StringVar(&in.Application, "application", "", "")
	fs.StringVar(&in.InstitutionID, "institution-id", "", "")
	fs.StringVar(&in.Country, "country", "", "")
	fs.StringVar(&in.PSUType, "psu-type", "", "")
	fs.IntVar(&in.ValidForDays, "valid-for-days", 0, "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	if in.Application == "" || in.InstitutionID == "" || in.Country == "" {
		say(m.stderr, "bank connect: --application, --institution-id and --country are required (see: ledger bank applications, ledger bank institutions)")
		return 2
	}
	// Anything else invalid is reported by the server, field by field.
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		s, err := c.StartBankConnection(ctx, in)
		if err != nil {
			return err
		}
		return m.emit(s, func(w io.Writer) { consentStartText(w, s) })
	})
}

func bankReconnect(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank reconnect")
	var days int
	fs.IntVar(&days, "valid-for-days", 0, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		s, err := c.ReconnectBankConnection(ctx, id, days)
		if err != nil {
			return err
		}
		return m.emit(s, func(w io.Writer) { consentStartText(w, s) })
	})
}

func bankRefresh(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank refresh")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		b, err := c.RefreshBankConnection(ctx, id)
		if err != nil {
			return err
		}
		return m.emit(b, func(w io.Writer) { bankConnectionText(w, b) })
	})
}

func bankDisconnect(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank disconnect")
	var version int64
	fs.Int64Var(&version, "version", 0, "")
	id, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v, err := m.resolveVersion(version, func() (int64, error) {
			b, err := c.GetBankConnection(ctx, id)
			if err != nil {
				return 0, err
			}
			return b.Version, nil
		})
		if err != nil {
			return err
		}
		b, err := c.DisconnectBankConnection(ctx, id, v)
		if err != nil {
			return err
		}
		return m.emit(b, func(w io.Writer) {
			bankConnectionText(w, b)
			if b.SessionNotEnded {
				_, _ = fmt.Fprintln(w)
				_, _ = fmt.Fprintln(w, sessionNotEndedText(b))
			}
		})
	})
}

// sessionNotEndedText is what a disconnect says when the access at the bank
// was left as it was. The date is that of the stored end of the consent, in UTC.
func sessionNotEndedText(b *ledgerclient.BankConnection) string {
	until := ""
	if t, err := time.Parse(time.RFC3339Nano, deref(b.ConsentValidUntil)); err == nil {
		until = t.UTC().Format(time.DateOnly)
	}
	open := "end it there."
	if until != "" {
		open = "it ends on " + until + " unless you end it there."
	}
	return b.Institution.Name + " is disconnected in Ledger. Ledger did not end the access at your bank. If it is still open, " + open
}

// consentStartText prints the consent page. The URL is the one thing the
// person needs; it holds a one-time state, never a bank credential.
func consentStartText(w io.Writer, s *ledgerclient.BankConsentStart) {
	kv(w, "connection", s.Connection.ID, "status", s.Connection.Status, "bank", s.Connection.Institution.Name)
	_, _ = fmt.Fprintln(w, "Open this page in a browser and approve access at the bank:")
	_, _ = fmt.Fprintln(w, "  "+printable(s.AuthorizationURL))
	_, _ = fmt.Fprintln(w, "The connection becomes active when the bank redirects back to Ledger's web UI; until then it is not connected and nothing is fetched.")
}

func bankConnectionText(w io.Writer, b *ledgerclient.BankConnection) {
	pairs := []string{"id", b.ID, "bank", b.Institution.Name + " (" + b.Institution.Country + ")",
		"application", b.Application + " (" + b.Mode + " mode, " + b.Environment + ")",
		"status", b.Status, "freshness", b.Freshness, "as of", b.AsOf,
		"consent until", deref(b.ConsentValidUntil), "version", strconv.FormatInt(b.Version, 10)}
	if b.NeedsReconnect {
		pairs = append(pairs, "action", "reconnect needed: ledger bank reconnect "+b.ID)
	}
	if b.ConsentExpiresSoon {
		pairs = append(pairs, "notice", "consent ends soon")
	}
	if b.RefreshRunning {
		pairs = append(pairs, "refreshing", "yes: a refresh is still running, read the connection again later")
	}
	if e := b.LastError; e != nil {
		pairs = append(pairs, "last error", e.Kind+" "+e.Code)
	}
	if r := b.LastRefreshRun; r != nil {
		s := r.Outcome + " at " + r.StartedAt
		if r.Error != nil {
			s += " (" + r.Error.Kind + " " + r.Error.Code + ")"
		}
		pairs = append(pairs, "last refresh", s)
	}
	kv(w, pairs...)
	if len(b.Accounts) == 0 {
		return
	}
	_, _ = fmt.Fprintln(w)
	tw := table(w, "ACCOUNT", "NAME", "CURRENCY", "HINT", "FRESHNESS", "LAST SUCCESS", "BALANCES")
	for _, a := range b.Accounts {
		var bal []string
		for _, x := range a.Balances {
			bal = append(bal, x.Type+" "+money(x.Amount)+" (obtained "+x.ObtainedAt+")")
		}
		balances := strings.Join(bal, "; ")
		if balances == "" {
			balances = "none reported"
		}
		state := a.Freshness.State
		if a.NoLongerReported {
			state += " (no longer reported)"
		}
		row(tw, a.ID, a.Name, a.Currency, deref(a.IdentifierHint), state, deref(a.Freshness.LastSuccessAt), balances)
	}
	_ = tw.Flush()
}

// bankKeyText says whether an application's private key is set and readable,
// never anything of the key itself.
// idText is the identifier a stored application is reached by when its name
// is shared with a configured one; configured applications have none.
func idText(a ledgerclient.BankApplication) string {
	if a.ID == nil {
		return "-"
	}
	return *a.ID
}

func bankKeyText(a ledgerclient.BankApplication) string {
	switch {
	case !a.PrivateKeySet:
		return "unset"
	case a.PrivateKeyState != nil && *a.PrivateKeyState != "ok":
		return *a.PrivateKeyState
	}
	return "set"
}

func bankApplicationText(w io.Writer, a *ledgerclient.BankApplication) {
	pairs := []string{"name", a.Name, "source", a.Source, "enabled", strconv.FormatBool(a.Enabled),
		"mode", a.Mode + " (" + a.AccountAccess + " accounts)", "environment", a.Environment,
		"private key", bankKeyText(*a), "public key sha256", a.PublicKeySHA256, "apply", applyText(a.ApplyState)}
	if a.ID != nil {
		pairs = append(pairs, "id", *a.ID)
	}
	if a.AppID != nil {
		pairs = append(pairs, "application id", *a.AppID)
	}
	if a.BaseURL != nil {
		pairs = append(pairs, "base url", *a.BaseURL)
	} else if a.Source == "api" {
		pairs = append(pairs, "base url", "(the shared banking.enable_banking.base_url)")
	}
	if a.Version != nil {
		pairs = append(pairs, "version", strconv.FormatInt(*a.Version, 10))
	}
	kv(w, pairs...)
}

// readKeyFile reads a PEM private key from a file on this machine for a
// bank application; the key goes to the server and is never printed.
func (m *mgmt) readKeyFile(path string) (string, error) {
	b, err := m.env.readFile(path)
	if err != nil {
		return "", fmt.Errorf("cannot read the private key file: %w", errPathOnly(err))
	}
	return string(b), nil
}

// errPathOnly keeps the file error without the content.
func errPathOnly(err error) error {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		return pe.Err
	}
	return err
}

func bankApplication(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank application")
	name, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		a, err := c.GetBankApplication(ctx, name)
		if err != nil {
			return err
		}
		return m.emit(a, func(w io.Writer) { bankApplicationText(w, a) })
	})
}

func bankApplicationAdd(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank application-add")
	var in ledgerclient.NewBankApplication
	var keyFile, enabled string
	fs.StringVar(&in.Name, "name", "", "")
	fs.StringVar(&in.Mode, "mode", "", "")
	fs.StringVar(&in.Environment, "environment", "", "")
	fs.StringVar(&in.AppID, "app-id", "", "")
	fs.StringVar(&in.BaseURL, "base-url", "", "")
	fs.StringVar(&enabled, "enabled", "", "")
	fs.StringVar(&keyFile, "private-key-file", "", "")
	if _, rc := m.parse(fs, args, false); rc != 0 {
		return max(rc, 0)
	}
	if in.Name == "" || in.Mode == "" || in.AppID == "" || keyFile == "" {
		say(m.stderr, "bank application-add: --name, --mode (app or developer), --app-id and --private-key-file are required")
		return 2
	}
	if enabled != "" {
		b, err := strconv.ParseBool(enabled)
		if err != nil {
			say(m.stderr, "bank application-add: --enabled must be true or false")
			return 2
		}
		in.Enabled = &b
	}
	key, err := m.readKeyFile(keyFile)
	if err != nil {
		say(m.stderr, "bank application-add: "+printable(err.Error()))
		return 2
	}
	in.PrivateKey = key
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		a, err := c.CreateBankApplication(ctx, in)
		if err != nil {
			return err
		}
		return m.emit(a, func(w io.Writer) { bankApplicationText(w, a) })
	})
}

func bankApplicationSet(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank application-set")
	var version int64
	var rename, mode, environment, appID, baseURL, enabled, keyFile string
	var clearBase bool
	fs.Int64Var(&version, "version", 0, "")
	fs.StringVar(&rename, "rename", "", "")
	fs.StringVar(&mode, "mode", "", "")
	fs.StringVar(&environment, "environment", "", "")
	fs.StringVar(&appID, "app-id", "", "")
	fs.StringVar(&baseURL, "base-url", "", "")
	fs.BoolVar(&clearBase, "clear-base-url", false, "")
	fs.StringVar(&enabled, "enabled", "", "")
	fs.StringVar(&keyFile, "private-key-file", "", "")
	name, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	patch := ledgerclient.MergePatch{}
	for k, v := range map[string]string{"name": rename, "mode": mode, "environment": environment, "app_id": appID, "base_url": baseURL} {
		if v != "" {
			patch[k] = v
		}
	}
	if clearBase {
		if baseURL != "" {
			say(m.stderr, "bank application-set: --base-url and --clear-base-url exclude each other")
			return 2
		}
		patch["base_url"] = nil
	}
	if enabled != "" {
		b, err := strconv.ParseBool(enabled)
		if err != nil {
			say(m.stderr, "bank application-set: --enabled must be true or false")
			return 2
		}
		patch["enabled"] = b
	}
	if keyFile != "" {
		key, err := m.readKeyFile(keyFile)
		if err != nil {
			say(m.stderr, "bank application-set: "+printable(err.Error()))
			return 2
		}
		patch["private_key"] = key
	}
	if len(patch) == 0 {
		say(m.stderr, "bank application-set: nothing to change (see --help)")
		return 2
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v, err := m.resolveVersion(version, func() (int64, error) {
			a, err := c.GetBankApplication(ctx, name)
			if err != nil {
				return 0, err
			}
			if a.Version == nil {
				return 0, errors.New("this application is defined in the configuration and cannot be changed here")
			}
			return *a.Version, nil
		})
		if err != nil {
			return err
		}
		a, err := c.UpdateBankApplication(ctx, name, v, patch)
		if err != nil {
			return err
		}
		return m.emit(a, func(w io.Writer) { bankApplicationText(w, a) })
	})
}

func bankApplicationDelete(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("bank application-delete")
	var version int64
	fs.Int64Var(&version, "version", 0, "")
	name, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		v, err := m.resolveVersion(version, func() (int64, error) {
			a, err := c.GetBankApplication(ctx, name)
			if err != nil {
				return 0, err
			}
			if a.Version == nil {
				return 0, errors.New("this application is defined in the configuration and cannot be deleted here")
			}
			return *a.Version, nil
		})
		if err != nil {
			return err
		}
		if err := c.DeleteBankApplication(ctx, name, v); err != nil {
			return err
		}
		return m.emit(map[string]any{"deleted": name}, func(w io.Writer) { _, _ = fmt.Fprintln(w, "deleted "+name) })
	})
}

package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
	settingsstore "github.com/aurimasniekis/go-ledger/internal/store/settings"
)

// runConfig implements "ledger config <check|env|schema>". base supplies the
// environment and file system so tests can replace them; its other fields are
// filled from the command line.
func runConfig(args []string, stdout, stderr io.Writer, base config.Options) int {
	if len(args) == 0 {
		say(stderr, "usage: ledger config <check|env|schema>")
		return 2
	}
	switch args[0] {
	case "env":
		if len(args) > 1 {
			say(stderr, "ledger config env: takes no arguments")
			return 2
		}
		_, _ = io.WriteString(stdout, config.ExampleEnv())
		return 0
	case "schema":
		if len(args) > 1 {
			say(stderr, "ledger config schema: takes no arguments")
			return 2
		}
		_, _ = io.WriteString(stdout, config.ExampleSchema())
		return 0
	case "check":
		return configCheck(args[1:], stdout, stderr, base)
	default:
		say(stderr, fmt.Sprintf("ledger config: unknown subcommand %q (want check, env or schema)", args[0]))
		return 2
	}
}

func configCheck(args []string, stdout, stderr io.Writer, base config.Options) int {
	fs := flag.NewFlagSet("ledger config check", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fl := config.RegisterFlags(fs)
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if fs.NArg() > 0 {
		say(stderr, "ledger config check: unexpected argument "+fmt.Sprintf("%q", fs.Arg(0)))
		return 2
	}
	opts := fl.Options()
	opts.LookupEnv, opts.ReadFile, opts.Environ = base.LookupEnv, base.ReadFile, base.Environ
	// As in ledger serve, a runtime setting's validation waits for the stored
	// layer; without a readable one the deferred problems are errors below.
	opts.Defer = runtimeKey
	res, err := config.Load(opts)
	if err != nil {
		// Warn before the error: a typo in a variable name is often why
		// validation failed.
		var ce *config.Error
		if errors.As(err, &ce) {
			warnUnknown(stderr, ce.UnknownEnv)
		}
		say(stderr, "ledger: "+err.Error())
		return 1
	}
	// The stored settings layer (ADR-0066) sits between the defaults and the
	// YAML file; when the database can be read it is part of what check
	// validates and shows.
	stored, eff, err := readStoredLayer(res)
	if err == nil && stored.rows == nil && len(res.Deferred) > 0 {
		// No stored layer could resolve them: the configuration is invalid
		// as ledger serve would find it.
		warnUnknown(stderr, res.UnknownEnv)
		say(stderr, "ledger: "+(&config.Error{Problems: res.Deferred}).Error())
		return 1
	}
	if err != nil {
		var ce *config.Error
		if errors.As(err, &ce) {
			say(stderr, "ledger: the stored settings are invalid: "+oneLine(err))
			say(stderr, "  "+recoveryHint(err))
			return 1
		}
		say(stderr, "ledger: "+printable(err.Error()))
		return 1
	}
	// serve refuses an enabled decision task whose provider has no adapter in
	// this build; check must refuse the same.
	if err := checkDecisions(eff.Config.Decisions); err != nil {
		say(stderr, "ledger: "+err.Error())
		return 1
	}
	reportSources(stdout, eff)
	say(stdout)
	reportStored(stdout, res, stored)
	return 0
}

// storedLayer is what "config check" found in the database.
type storedLayer struct {
	// note says why there is nothing to show (no database, not readable).
	note string
	rows []reg.Stored
}

// readStoredLayer reads the stored settings layer through a read-only
// connection (the server may be running) and returns the effective
// configuration with it applied. A database that cannot be read, or has no
// settings table yet, is a note, not an error; an invalid stored layer is an
// error (*config.Error).
func readStoredLayer(res *config.Result) (storedLayer, *config.Result, error) {
	path := res.Config.Database.Path
	if _, err := os.Stat(path); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return storedLayer{note: "no database at " + path + " yet: nothing is stored"}, res, nil
		}
		return storedLayer{note: "the database cannot be read: " + err.Error()}, res, nil
	}
	db, err := store.OpenReadOnly(path, res.Config.Database.BusyTimeout)
	if err != nil {
		return storedLayer{note: "the database cannot be read: " + err.Error()}, res, nil
	}
	defer func() { _ = db.Close() }()
	rows, err := settingsstore.ReadGroups(context.Background(), db)
	if err != nil {
		return storedLayer{note: "the database cannot be read (no settings table yet? start ledger serve once to migrate it)"}, res, nil
	}
	eff, err := settings.Effective(res, rows)
	if err != nil {
		return storedLayer{}, nil, err
	}
	return storedLayer{rows: rows}, eff, nil
}

// reportStored prints the stored layer under the effective values.
func reportStored(w io.Writer, res *config.Result, s storedLayer) {
	say(w, "stored settings (written through the API; values a configuration layer pins are not used):")
	if s.note != "" {
		say(w, "  "+printable(s.note))
		return
	}
	printStored(w, res, s.rows, "", nil, nil)
}

// reportSources prints how the configuration was assembled and the effective
// values. Secrets show only whether they are set; names, never values, of .env
// variables are listed.
func reportSources(w io.Writer, res *config.Result) {
	say(w, "configuration OK")
	switch {
	case res.ConfigFile == "":
		say(w, "config file: none named (defaults and environment only)")
	case res.ConfigFound:
		say(w, "config file:", res.ConfigFile)
	default:
		say(w, "config file:", res.ConfigFile, "(not found; using environment and defaults)")
	}
	if res.EnvFileFound {
		say(w, fmt.Sprintf("env file: %s (%d variables loaded: %s)", res.EnvFile, len(res.EnvLoaded), strings.Join(res.EnvLoaded, ", ")))
	} else {
		say(w, "env file:", res.EnvFile, "(not found)")
	}
	warnUnknown(w, res.UnknownEnv)
	say(w)
	for _, f := range config.Fields() {
		say(w, fmt.Sprintf("%s = %s  [%s]", f.Path, display(f, &res.Config), res.Sources[f.Path]))
	}
}

// warnUnknown prints one warning per unrecognised LEDGER_ variable name.
func warnUnknown(w io.Writer, names []string) {
	for _, n := range names {
		say(w, "warning: unknown variable "+n+" is ignored (check the spelling)")
	}
}

func display(f config.Field, c *config.Config) string {
	v := f.Value(c)
	if f.Secret {
		if s, _ := v.(string); s != "" {
			return "<set>"
		}
		return "<unset>"
	}
	switch x := v.(type) {
	case time.Duration:
		return x.String()
	case []string:
		return "[" + strings.Join(x, ",") + "]"
	case string:
		return fmt.Sprintf("%q", x)
	}
	return fmt.Sprint(v)
}

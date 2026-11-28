package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
	settingsstore "github.com/aurimasniekis/go-ledger/internal/store/settings"
)

// runSettingsReseal implements "ledger settings reseal --old-kek-file".
func runSettingsReseal(args []string, stdout, stderr io.Writer, env opsEnv) int {
	fs := flag.NewFlagSet("ledger settings reseal", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() {
		say(stderr, settingsHostUsage)
		fs.PrintDefaults()
	}
	oldFile := fs.String("old-kek-file", "", "file holding the previous key-encryption key (required)")
	fl := config.RegisterFlags(fs)
	cfg, code := loadDBConfig(fs, fl, args, stderr, env)
	if cfg == nil {
		return code
	}
	if fs.NArg() != 0 || *oldFile == "" {
		say(stderr, settingsHostUsage)
		return 2
	}
	readFile := env.Options.ReadFile
	if readFile == nil {
		readFile = os.ReadFile
	}
	data, err := readFile(*oldFile)
	if err != nil {
		var pe *os.PathError
		if errors.As(err, &pe) {
			err = pe.Err // the path is already named
		}
		say(stderr, fmt.Sprintf("ledger settings: cannot read %s: %v", *oldFile, err))
		return 1
	}
	// The same rule as kek.file: trailing line breaks are not part of the key.
	oldKEK := strings.TrimRight(string(data), "\r\n")
	if oldKEK == "" {
		say(stderr, "ledger settings: "+*oldFile+" is empty")
		return 1
	}
	if err := ensureDir(cfg.Database.Path); err != nil {
		say(stderr, "ledger settings: "+err.Error())
		return 1
	}
	lock, err := store.LockInstance(cfg.Database.Path)
	if err != nil {
		say(stderr, "ledger settings: "+err.Error()+"; stop it first")
		return 1
	}
	defer func() { _ = lock.Close() }()
	ctx := context.Background()
	db, err := store.Open(ctx, cfg.Database.Path, store.Options{BusyTimeout: cfg.Database.BusyTimeout})
	if err != nil {
		say(stderr, "ledger settings: "+err.Error())
		return 1
	}
	defer func() { _ = db.Close() }()
	res, err := settings.Reseal(ctx, settingsstore.New(db, store.NewAuditLog(db), env.Now, nil), oldKEK, cfg.KEK.Value)
	var ue *settings.UnopenableError
	if errors.As(err, &ue) {
		say(stderr, "ledger settings: nothing was resealed: these integration secrets open with neither the old nor the configured key-encryption key:")
		for _, r := range ue.Secrets {
			say(stderr, "  "+r.String())
		}
		say(stderr, "write them again through the API (or the configuration) once the server runs, or find the key they were sealed with")
		return 1
	}
	if err != nil {
		say(stderr, "ledger settings: "+err.Error())
		return 1
	}
	say(stdout, fmt.Sprintf("resealed %d integration secret(s); %d already used the configured key", res.Resealed, res.Current))
	return 0
}

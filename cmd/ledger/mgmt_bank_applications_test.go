package main

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// TestCLIBankApplications drives the bank-application commands through the
// real handlers: add with a key file, show, change, refuse a configured
// application, delete. The key is read from a file, sent to the server and
// never printed. Offline: nothing contacts Enable Banking.
func TestCLIBankApplications(t *testing.T) {
	c := newCLIFixture(t)
	keys := testEBKeys()
	keyFile := filepath.Join(t.TempDir(), "app.pem")
	if err := os.WriteFile(keyFile, []byte(keys.pem[0]), 0o600); err != nil {
		t.Fatal(err)
	}
	needles := leakNeedles(keys.pem[0])
	// run is c.run that also fails when any part of the key is printed.
	run := func(tok string, args ...string) (int, string, string) {
		t.Helper()
		rc, out, errb := c.run(tok, args...)
		for _, n := range needles {
			if strings.Contains(out, n) || strings.Contains(errb, n) {
				t.Fatalf("%v printed part of the private key", args)
			}
		}
		return rc, out, errb
	}

	// Required options, and a missing or unreadable key file, are usage errors.
	c.fail(adminToken, 2, "--name, --mode", "bank", "application-add", "--name", "alpha")
	c.fail(adminToken, 2, "cannot read the private key file", "bank", "application-add", "--name", "alpha", "--mode", "app", "--app-id", appUUIDApp, "--private-key-file", filepath.Join(t.TempDir(), "missing.pem"))
	c.fail(adminToken, 2, "--enabled must be true or false", "bank", "application-add", "--name", "alpha", "--mode", "app", "--app-id", appUUIDApp, "--private-key-file", keyFile, "--enabled", "maybe")

	var made ledgerclient.BankApplication
	c.json(adminToken, &made, "bank", "application-add", "--name", "alpha", "--mode", "app", "--app-id", appUUIDApp, "--private-key-file", keyFile, "--base-url", "http://127.0.0.1:9")
	if made.Name != "alpha" || made.Source != "api" || !made.PrivateKeySet || made.PublicKeySHA256 != fingerprint(keys.key[0]) || made.Version == nil || *made.Version != 1 {
		t.Fatalf("add: %+v", made)
	}
	rc, out, errb := run(adminToken, "bank", "applications")
	if rc != 0 || !strings.Contains(out, "alpha") || !strings.Contains(out, "api") || !strings.Contains(out, "config") || !strings.Contains(out, "applied") {
		t.Fatalf("applications: %d %s %s", rc, out, errb)
	}
	rc, out, errb = run(adminToken, "bank", "application", "alpha")
	if rc != 0 || !strings.Contains(out, fingerprint(keys.key[0])) || !strings.Contains(out, "base url") || !strings.Contains(out, "private key") {
		t.Fatalf("application: %d %s %s", rc, out, errb)
	}

	c.fail(adminToken, 2, "nothing to change", "bank", "application-set", "alpha")
	c.fail(adminToken, 2, "exclude each other", "bank", "application-set", "alpha", "--base-url", "http://127.0.0.1:9", "--clear-base-url")
	var set ledgerclient.BankApplication
	c.json(adminToken, &set, "bank", "application-set", "alpha", "--enabled", "false", "--clear-base-url")
	if set.Enabled || set.BaseURL != nil || set.Version == nil || *set.Version != 2 {
		t.Fatalf("set: %+v", set)
	}
	c.fail(adminToken, 1, "base_url", "bank", "application-set", "alpha", "--base-url", "ftp://x")
	c.json(adminToken, &set, "bank", "application-set", "alpha", "--rename", "omega", "--version", "2")
	if set.Name != "omega" {
		t.Fatalf("rename: %+v", set)
	}

	// A configured application cannot be changed or deleted from here.
	c.fail(adminToken, 1, "defined in the configuration", "bank", "application-set", "fake-app", "--enabled", "false")
	c.fail(adminToken, 1, "defined in the configuration", "bank", "application-delete", "fake-app")

	// A read-only user can neither read nor write.
	c.fail(roToken, 1, "", "bank", "applications")
	c.fail(roToken, 1, "", "bank", "application-add", "--name", "beta", "--mode", "developer", "--app-id", appUUIDDev, "--private-key-file", keyFile)

	rc, out, errb = run(adminToken, "bank", "application-delete", "omega")
	if rc != 0 || !strings.Contains(out, "deleted omega") {
		t.Fatalf("delete: %d %s %s", rc, out, errb)
	}
	c.fail(adminToken, 1, "no such bank application", "bank", "application", "omega")
}

// A stored application that shares its name with a configured one is listed
// with its id and is disabled and deleted through that id (C-S7c-shadow); by
// name the CLI still reaches the configured one and refuses.
func TestCLIShadowedBankApplication(t *testing.T) {
	c := newCLIFixture(t)
	keyFile := filepath.Join(t.TempDir(), "app.pem")
	if err := os.WriteFile(keyFile, []byte(testEBKeys().pem[0]), 0o600); err != nil {
		t.Fatal(err)
	}
	var made ledgerclient.BankApplication
	c.json(adminToken, &made, "bank", "application-add", "--name", "alpha", "--mode", "app", "--app-id", appUUIDApp, "--private-key-file", keyFile)
	id := *made.ID
	err := c.api.db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE bank_applications SET name = 'fake-app' WHERE id = ?", id)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	rc, out, errb := c.run(adminToken, "bank", "applications")
	if rc != 0 || !strings.Contains(out, id) || strings.Count(out, "fake-app") != 2 {
		t.Fatalf("applications: %d %s %s", rc, out, errb)
	}
	c.fail(adminToken, 1, "defined in the configuration", "bank", "application-set", "fake-app", "--enabled", "false")
	c.fail(adminToken, 1, "setting_pinned", "bank", "application-set", id, "--enabled", "true")
	var set ledgerclient.BankApplication
	c.json(adminToken, &set, "bank", "application-set", id, "--enabled", "false")
	if set.Enabled || set.Source != "api" || set.Name != "fake-app" {
		t.Fatalf("disable by id: %+v", set)
	}
	rc, out, errb = c.run(adminToken, "bank", "application-delete", id)
	if rc != 0 || !strings.Contains(out, "deleted "+id) {
		t.Fatalf("delete by id: %d %s %s", rc, out, errb)
	}
	c.fail(adminToken, 1, "no such bank application", "bank", "application", id)
}

package main

import (
	"strings"
	"testing"
)

// The settings CLI passes reclassify on set and on the API reset (ADR-0066
// point 6a): without it a zone change is the API's refusal, naming both zones.
func TestSettingsCLIReclassify(t *testing.T) {
	c := newCLIFixture(t) // captured zone UTC
	c.fail(adminToken, 1, "reclassification_required", "settings", "set", "reporting", "timezone=Asia/Tokyo")
	c.fail(adminToken, 1, "from UTC to Asia/Tokyo", "settings", "set", "reporting", "timezone=Asia/Tokyo")
	rc, out, errb := c.run(adminToken, "settings", "set", "reporting", "timezone=Asia/Tokyo", "--reclassify")
	if rc != 0 || !strings.Contains(out, "Asia/Tokyo") {
		t.Fatalf("set --reclassify: %d %s %s", rc, out, errb)
	}
	// A currency needs no reclassify; --reclassify on another group is the
	// API's refusal.
	if rc, out, errb := c.run(adminToken, "settings", "set", "reporting", "currency=EUR"); rc != 0 {
		t.Fatalf("currency: %d %s %s", rc, out, errb)
	}
	c.fail(adminToken, 1, "validation_failed", "settings", "set", "mcp", "burst=7", "--reclassify")

	c.fail(adminToken, 1, "reclassification_required", "settings", "reset", "reporting")
	if rc, out, errb := c.run(adminToken, "settings", "reset", "reporting", "--reclassify"); rc != 0 || !strings.Contains(out, "captured") {
		t.Fatalf("reset --reclassify: %d %s %s", rc, out, errb)
	}
}
